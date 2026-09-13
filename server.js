const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

loadEnvFile();

const PORT = Number(process.env.PORT || 3000);
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/+$/, "");
const STEAM_OPENID_URL = "https://steamcommunity.com/openid/login";
const SESSION_COOKIE = "rarerun_session";
const NONCE_COOKIE = "rarerun_steam_nonce";
const sessions = new Map();

class AppError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function loadEnvFile() {
  const envPath = path.join(__dirname, ".env");
  if (!fs.existsSync(envPath)) {
    return;
  }

  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const separator = trimmed.indexOf("=");
    if (separator === -1) {
      continue;
    }

    const key = trimmed.slice(0, separator).trim();
    let value = trimmed.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function randomToken() {
  return crypto.randomBytes(24).toString("base64url");
}

function parseCookies(req) {
  const header = req.headers.cookie || "";
  return Object.fromEntries(
    header
      .split(";")
      .map((cookie) => cookie.trim())
      .filter(Boolean)
      .map((cookie) => {
        const separator = cookie.indexOf("=");
        if (separator === -1) {
          return [cookie, ""];
        }
        return [
          decodeURIComponent(cookie.slice(0, separator)),
          decodeURIComponent(cookie.slice(separator + 1)),
        ];
      })
  );
}

function buildCookie(name, value, options = {}) {
  const parts = [`${encodeURIComponent(name)}=${encodeURIComponent(value)}`];
  parts.push("Path=/");
  parts.push("HttpOnly");
  parts.push("SameSite=Lax");

  if (options.maxAge !== undefined) {
    parts.push(`Max-Age=${options.maxAge}`);
  }

  return parts.join("; ");
}

function send(res, statusCode, body, headers = {}) {
  res.writeHead(statusCode, headers);
  res.end(body);
}

function sendJson(res, statusCode, payload) {
  send(res, statusCode, JSON.stringify(payload), {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
}

function redirect(res, location, cookies = []) {
  const headers = { Location: location };
  if (cookies.length > 0) {
    headers["Set-Cookie"] = cookies;
  }
  send(res, 302, "", headers);
}

function serveIndex(res) {
  const html = enhanceIndexHtml(fs.readFileSync(path.join(__dirname, "index.html"), "utf8"));
  send(res, 200, html, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });
}

function enhanceIndexHtml(html) {
  return html
    .replace(
      "      font-weight: 900;\n    }",
      `      font-weight: 900;
      overflow: hidden;
    }

    .avatar img {
      width: 100%;
      height: 100%;
      object-fit: cover;
    }`
    )
    .replace(
      "    .preview {",
      `    .auth-status {
      min-height: 20px;
      margin-top: 14px;
      color: var(--muted);
      font-size: 14px;
    }

    .auth-status.success {
      color: var(--green);
    }

    .auth-status.error {
      color: var(--red);
    }

    .preview {`
    )
    .replace(
      '<button class="btn steam" type="button" data-screen="result">Steam 계정 연동</button>',
      '<button id="steamLoginButton" class="btn steam" type="button">Steam 계정 연동</button>'
    )
    .replace(
      "          </div>\n        </div>\n\n        <aside class=\"preview\"",
      "          </div>\n          <div id=\"authStatus\" class=\"auth-status\" aria-live=\"polite\"></div>\n        </div>\n\n        <aside class=\"preview\""
    )
    .replace(
      '<div class="mini-profile">\n              <div class="avatar">S</div>\n              <div>\n                <strong>solo_clearer_91</strong>\n                <div class="muted small">최근 2주 플레이 18.4시간</div>',
      '<div class="mini-profile">\n              <div id="previewAvatar" class="avatar">S</div>\n              <div>\n                <strong id="previewName">solo_clearer_91</strong>\n                <div id="previewMeta" class="muted small">최근 2주 플레이 18.4시간</div>'
    )
    .replace(
      '<div class="profile">\n            <div class="avatar">S</div>\n            <div>\n              <h2>solo_clearer_91</h2>\n              <div class="muted small">Steam 연동됨 · 공개 프로필</div>',
      '<div class="profile">\n            <div id="profileAvatar" class="avatar">S</div>\n            <div>\n              <h2 id="profileName">solo_clearer_91</h2>\n              <div id="profileMeta" class="muted small">Steam 연동 대기 중 · 더미 분석 결과</div>'
    )
    .replace("</body>", `${clientAuthScript()}\n</body>`);
}

function clientAuthScript() {
  return `<script>
    (() => {
      const steamLoginButton = document.getElementById("steamLoginButton");
      const authStatus = document.getElementById("authStatus");
      const screens = document.querySelectorAll(".screen");
      const authMessages = {
        auth_failed: "Steam 인증에 실패했습니다. 잠시 후 다시 시도해주세요.",
        steam_api_key_missing: "서버에 STEAM_API_KEY가 설정되어 있지 않습니다.",
        steam_api_failed: "Steam API 요청에 실패했습니다. API 키와 네트워크 상태를 확인해주세요.",
        profile_not_found: "Steam 프로필 정보를 찾을 수 없습니다."
      };

      if (steamLoginButton) {
        steamLoginButton.addEventListener("click", () => {
          setAuthStatus("Steam 로그인 페이지로 이동 중입니다.", "");
          window.location.href = "/auth/steam";
        });
      }

      function showScreen(targetId) {
        screens.forEach((screen) => {
          screen.classList.toggle("active", screen.id === targetId);
        });
        window.scrollTo({ top: 0, behavior: "smooth" });
      }

      function setAuthStatus(message, state) {
        if (!authStatus) {
          return;
        }
        authStatus.textContent = message;
        authStatus.className = ("auth-status " + (state || "")).trim();
      }

      function setAvatar(elementId, user) {
        const avatar = document.getElementById(elementId);
        if (!avatar) {
          return;
        }

        const imageUrl = user.avatarfull || user.avatarmedium || user.avatar;
        if (!imageUrl) {
          avatar.textContent = (user.personaname || "S").slice(0, 1).toUpperCase();
          return;
        }

        avatar.innerHTML = "";
        const image = document.createElement("img");
        image.src = imageUrl;
        image.alt = user.personaname + " 프로필 이미지";
        avatar.appendChild(image);
      }

      function updateSteamProfile(user) {
        document.getElementById("profileName").textContent = user.personaname;
        document.getElementById("profileMeta").textContent = "Steam 연동됨 · SteamID " + user.steamid;
        document.getElementById("previewName").textContent = user.personaname;
        document.getElementById("previewMeta").textContent = "SteamID " + user.steamid;
        setAvatar("profileAvatar", user);
        setAvatar("previewAvatar", user);
      }

      async function loadLoginState() {
        const params = new URLSearchParams(window.location.search);
        const loginResult = params.get("login");
        const reason = params.get("reason");

        if (loginResult === "error") {
          setAuthStatus(authMessages[reason] || "로그인 처리 중 오류가 발생했습니다.", "error");
        } else if (loginResult === "success") {
          setAuthStatus("Steam 로그인 성공. 사용자 정보를 불러오는 중입니다.", "");
        }

        try {
          const response = await fetch("/api/me", { headers: { Accept: "application/json" } });
          if (!response.ok) {
            throw new Error("Session request failed");
          }

          const data = await response.json();
          if (data.authenticated && data.user) {
            updateSteamProfile(data.user);
            setAuthStatus("Steam 계정 연동 완료.", "success");
            showScreen("result");
          }
        } catch (error) {
          if (loginResult === "success") {
            setAuthStatus("로그인 상태 확인에 실패했습니다.", "error");
          }
        } finally {
          if (loginResult || params.has("logout")) {
            window.history.replaceState({}, "", window.location.pathname);
          }
        }
      }

      loadLoginState();
    })();
  </script>`;
}

function startSteamLogin(res) {
  const nonce = randomToken();
  const callbackUrl = new URL("/auth/steam/callback", BASE_URL);
  callbackUrl.searchParams.set("nonce", nonce);

  const steamUrl = new URL(STEAM_OPENID_URL);
  steamUrl.searchParams.set("openid.ns", "http://specs.openid.net/auth/2.0");
  steamUrl.searchParams.set("openid.mode", "checkid_setup");
  steamUrl.searchParams.set("openid.return_to", callbackUrl.toString());
  steamUrl.searchParams.set("openid.realm", `${BASE_URL}/`);
  steamUrl.searchParams.set(
    "openid.identity",
    "http://specs.openid.net/auth/2.0/identifier_select"
  );
  steamUrl.searchParams.set(
    "openid.claimed_id",
    "http://specs.openid.net/auth/2.0/identifier_select"
  );

  redirect(res, steamUrl.toString(), [buildCookie(NONCE_COOKIE, nonce, { maxAge: 300 })]);
}

async function verifySteamOpenId(url) {
  const claimedId = url.searchParams.get("openid.claimed_id");
  if (url.searchParams.get("openid.mode") !== "id_res" || !claimedId) {
    throw new AppError("auth_failed", "Steam OpenID response was not successful.");
  }

  const body = new URLSearchParams();
  for (const [key, value] of url.searchParams.entries()) {
    if (key.startsWith("openid.")) {
      body.append(key, value);
    }
  }
  body.set("openid.mode", "check_authentication");

  const response = await fetch(STEAM_OPENID_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (!response.ok) {
    throw new AppError("auth_failed", "Steam OpenID verification request failed.");
  }

  const text = await response.text();
  if (!/^is_valid\s*:\s*true/m.test(text)) {
    throw new AppError("auth_failed", "Steam OpenID verification was rejected.");
  }

  const match = claimedId.match(/^https?:\/\/steamcommunity\.com\/openid\/id\/(\d+)$/);
  if (!match) {
    throw new AppError("auth_failed", "SteamID could not be extracted from claimed_id.");
  }

  return match[1];
}

async function fetchSteamProfile(steamid) {
  const apiKey = process.env.STEAM_API_KEY;
  if (!apiKey) {
    throw new AppError("steam_api_key_missing", "STEAM_API_KEY is not configured.");
  }

  const apiUrl = new URL("https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v0002/");
  apiUrl.searchParams.set("key", apiKey);
  apiUrl.searchParams.set("steamids", steamid);
  apiUrl.searchParams.set("format", "json");

  const response = await fetch(apiUrl);
  if (!response.ok) {
    throw new AppError("steam_api_failed", `Steam Web API returned ${response.status}.`);
  }

  const payload = await response.json();
  const player = payload.response?.players?.[0];
  if (!player) {
    throw new AppError("profile_not_found", "Steam profile was not returned.");
  }

  return {
    steamid: player.steamid,
    personaname: player.personaname,
    profileurl: player.profileurl,
    avatar: player.avatar,
    avatarmedium: player.avatarmedium,
    avatarfull: player.avatarfull,
  };
}

async function finishSteamLogin(req, res, url) {
  try {
    const cookies = parseCookies(req);
    const nonce = url.searchParams.get("nonce");
    if (!nonce || cookies[NONCE_COOKIE] !== nonce) {
      throw new AppError("auth_failed", "Steam login nonce did not match.");
    }

    const steamid = await verifySteamOpenId(url);
    const profile = await fetchSteamProfile(steamid);
    const sessionId = randomToken();
    sessions.set(sessionId, profile);

    redirect(res, "/?login=success", [
      buildCookie(SESSION_COOKIE, sessionId),
      buildCookie(NONCE_COOKIE, "", { maxAge: 0 }),
    ]);
  } catch (error) {
    const code = error instanceof AppError ? error.code : "steam_api_failed";
    redirect(res, `/?login=error&reason=${encodeURIComponent(code)}`, [
      buildCookie(NONCE_COOKIE, "", { maxAge: 0 }),
    ]);
  }
}

function getCurrentUser(req) {
  const cookies = parseCookies(req);
  const sessionId = cookies[SESSION_COOKIE];
  if (!sessionId) {
    return null;
  }
  return sessions.get(sessionId) || null;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, BASE_URL);

  if (req.method === "GET" && url.pathname === "/") {
    serveIndex(res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/auth/steam") {
    startSteamLogin(res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/auth/steam/callback") {
    finishSteamLogin(req, res, url);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/me") {
    const user = getCurrentUser(req);
    sendJson(res, 200, { authenticated: Boolean(user), user });
    return;
  }

  if (req.method === "GET" && url.pathname === "/auth/logout") {
    const cookies = parseCookies(req);
    if (cookies[SESSION_COOKIE]) {
      sessions.delete(cookies[SESSION_COOKIE]);
    }
    redirect(res, "/?logout=1", [buildCookie(SESSION_COOKIE, "", { maxAge: 0 })]);
    return;
  }

  send(res, 404, "Not found", { "Content-Type": "text/plain; charset=utf-8" });
});

server.listen(PORT, () => {
  console.log(`RareRun prototype running at ${BASE_URL}`);
});