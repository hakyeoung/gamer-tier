// Display copy only. This module is never imported by the planner or engine.
const core = {
  250900: {
    prompt: '이동과 눈물 공격 방향을 따로 조작하면서, 무작위 던전의 방을 실시간으로 탐험하고 적과 싸우며 비밀을 찾는 반복 도전이 마음에 들 것 같나요?',
    essential: ['기본 Rebirth의 Isaac, Normal 모드를 기준으로 해요. 일반 일시정지 메뉴에서는 진행이 멈췄다가 이어져요.'],
    details: ['기본 키보드에서는 WASD로 이동하고 방향키로 공격해요. 눈물 한 발마다 클릭하는 방식은 아니에요. 아이템에는 필드에서 직접 다가가요.'] },
  1942280: {
    prompt: '무기는 자동으로 발사하고, 캐릭터를 직접 움직여 실시간 적 웨이브에서 살아남으며 재료를 모으는 플레이가 마음에 들 것 같나요?',
    essential: ['20~90초 이어지는 웨이브 사이에는 상점에서 다음 웨이브를 준비해요. 수동 조준 옵션도 있어요.'],
    details: ['상점에서 고르는 시간에 제한이 있는지는 확인되지 않았어요.'] },
  881100: {
    prompt: '직접 이동하며 마법을 조준해 쏘고, 물질·지형의 반응을 활용해 동굴에서 살아남는 실시간 탐험이 마음에 들 것 같나요?',
    essential: ['이동·부유와 조준·발사를 직접 조작해요. 매번 달라지는 동굴은 지역마다 적·위험·자원 기회가 달라 대응을 바꿔요.'],
    details: ['눈 덮인 열린 지역과 좁은 금속 복도처럼 환경이 달라져요. 지팡이의 주문 구성은 영상에서 함께 볼 수 있는 활동이에요. 메뉴나 주문 편집 화면의 시간 규칙까지 확인한 질문은 아니에요.'] },
  247080: {
    prompt: '변화하는 던전을 탐험하며 음악의 박자에 맞춰 이동과 전투 행동을 직접 입력하는 플레이가 마음에 들 것 같나요?',
    essential: ['음악의 박자에 맞춰 행동이 진행돼요. 캐릭터마다 조작 방식에는 차이가 있어요.'], details: [] },
  2379780: {
    prompt: '손패에서 카드를 내거나 버리고 조커를 선택하며, 포커 족보의 점수를 높여 목표 점수를 넘기는 플레이가 마음에 들 것 같나요?',
    essential: ['기본 블라인드의 카드 선택에는 시간 제한이 없어요. 선택한 핸드의 점수가 처리된 뒤 다음 선택으로 이어져요.'], details: [] },
  646570: {
    prompt: '탑의 경로를 고르며 카드 덱과 유물을 구성하고, 턴마다 카드로 공격·방어를 결정하는 플레이가 마음에 들 것 같나요?',
    essential: ['턴을 마치면 적이 행동해요. 전투 사이에는 사건·휴식·상점·보상 등을 선택해요. 일부 적은 공격으로 체력 조건을 맞추면 현재 행동 의도가 바뀌기도 해요.'],
    details: ['실시간으로 캐릭터를 움직이는 방식보다 카드·경로·유물을 고르는 방식이에요. Slime의 분열처럼 조건에 따라 행동 의도가 바뀌는 사례가 있어요.'] },
  590380: {
    prompt: '격자 전장에서 메카를 턴마다 움직이며, 예고된 공격을 위치·방향·차단·무력화로 조정해 민간 건물을 지키는 전술이 마음에 들 것 같나요?',
    essential: ['섬마다 다른 지형·환경 효과·임무 목표를 고려해 임무와 대응을 골라요. 적이 정한 공격의 결과를 바꾸는 방식이에요.'],
    details: ['연기·균열, 동결, A.C.I.D. 같은 환경을 고려해요. 보통 적의 공격 기술 자체를 다시 고르게 하는 방식과는 구분돼요. 시간 제한이 전혀 없다는 설명은 아니에요.'] },
  262060: {
    prompt: '영웅을 모집·훈련해 원정을 준비하고, 턴제 파티 전투와 스트레스·회복·영지 관리를 함께 이어가는 플레이가 마음에 들 것 같나요?',
    essential: ['방문할 지역의 적·상태 이상·상호작용 대상의 위험에 맞춰 보급품과 파티를 준비해요. 전투에서는 적의 위치를 바꿔 사용할 기술을 제한하거나 유도할 수 있어요.'],
    details: ['일부 적은 특정 위치에서 행동이 하나로 정해져요. 마을의 모집·훈련·회복은 전투와 별도 단계이며, 이 단계의 시간 압박은 확인되지 않았어요.'] },
  266510: {
    prompt: '직접 만든 덱으로 카드 모험과 퀘스트를 진행하고, 전투가 생기면 캐릭터를 직접 조작해 실시간으로 공격·반격·회피하는 플레이가 마음에 들 것 같나요?',
    essential: ['카드 테이블에서의 선택과 별도 공간의 액션 전투를 번갈아 진행해요.'],
    details: ['원작 기본 게임을 기준으로 해요. 카드 위치로 이동해 만남과 선택 결과를 처리한 뒤 카드 모험을 이어가요.'] },
  1868140: {
    prompt: '직접 잠수해 어류를 잡고 위험에 대응한 뒤, 얻은 자원으로 초밥집을 운영하고 수익으로 장비를 강화하는 플레이가 마음에 들 것 같나요?',
    essential: ['낮의 잠수는 실시간 이동·포획·탈출, 밤의 식당은 메뉴 준비와 시간에 맞춘 음식 전달을 해요. 두 활동을 함께 생각해 주세요.'], details: [] },
  588650: {
    prompt: '횡스크롤 지역에서 이동·점프·무기 공격·구르기를 직접 조작하고, 실시간으로 적과 함정을 넘으며 출구와 다음 지역을 찾아 보스까지 나아가는 플레이가 마음에 들 것 같나요?',
    essential: ['지역 구성은 도전마다 달라지고 룬을 얻으면 일부 갈림길이 열려요. 장착 스킬을 직접 쓰며 일부 설치 스킬은 설치 후 스스로 공격해요.'], details: [] },
  692890: {
    prompt: '1인칭으로 직접 조준·사격하고 달리기·점프·슬라이드로 탄막을 피하면서, 적과 보스를 향해 실시간으로 전진하는 플레이가 마음에 들 것 같나요?',
    essential: ['일부 구성이 달라지는 레벨에서 무기와 레벨업 능력을 고르고, 일부 갈림길의 잠긴 경로나 비밀 구역을 찾아요. 클래스에 따라 배치한 드론은 스스로 공격하기도 해요.'], details: [] },
  1102190: {
    prompt: '턴마다 유닛·주문 카드를 고르고, 세 층의 용량과 앞뒤 위치를 고려해 방어선을 만들며 열차를 지키는 플레이가 마음에 들 것 같나요?',
    essential: ['턴을 마치면 양쪽 유닛의 전투가 자동 처리되고 살아남은 일반 적이 위층으로 올라가요. 주문으로 전투와 적의 위치에 개입하며, 전투 사이에는 카드·유물·강화로 가는 경로를 골라요.'],
    details: ['주문마다 대상이나 적용 층을 선택해요. Dripfall은 이동 가능한 적을 아래층으로 내리고 Dazed도 적용하는 사례예요.'] },
};

const experience = {
  E_ORIENTATION: { targets: {
    Q04_a: '직접 움직이고 반응하며, 타이밍과 회피를 즐기는 플레이가 마음에 들 것 같나요?',
    Q04_b: '전술·구성·계산과 자원 배분을 중심으로 하는 플레이가 마음에 들 것 같나요?',
  } },
  E_REALTIME: {},
  E_TURN: { prompt: '차례마다 다음 행동을 고르고 계산하는 전투가 마음에 들 것 같나요?',
    essential: ['턴제여도 게임에 따라 시간 제한이 있을 수 있어요.'] },
  E_MANUAL: { prompt: '캐릭터의 이동과 공격 타이밍을 모두 직접 조작하는 방식이 마음에 들 것 같나요?' },
  E_AUTO_MOVE: { prompt: '공격은 주로 자동으로 발사되고, 이동·회피·위치 선정에 집중하는 방식이 마음에 들 것 같나요?',
    essential: ['자동 발사와 자동 조준은 각각 다른 기능이에요.'] },
  E_BEAT: {},
  E_BEAT_COMFORT: { category: 'required_experience', prompt: '이동·공격을 반드시 박자에 맞춰야 한다면, 조작의 편안함과 흥미는 어떤가요?' },
  E_PREPARE: {},
  E_RESPOND: { prompt: '상황이 드러난 뒤 지금 가진 수단으로 대응하는 활동이 마음에 들 것 같나요?',
    essential: ['빠른 반사 조작뿐 아니라 가진 수단을 골라 대응하는 과정도 포함해요.'] },
  E_LIMIT_ACTION: {},
  E_REDIRECT: {},
  E_ATTACK_CUE: { prompt: '적이 공격하기 직전에 보이는 준비 동작을 읽고 위험을 알아차리는 플레이가 마음에 들 것 같나요?',
    essential: ['여기서는 지금 눈앞에 보이는 공격 직전 신호를 떠올려 주세요.'] },
  E_PATTERN_PREDICTION: { prompt: '적을 반복해서 관찰해 패턴이나 행동 조건을 익히고, 다음 행동을 스스로 예측하는 과정이 마음에 들 것 같나요?',
    essential: ['게임이 일부 안내를 제공해도 가능한 활동이에요. 공격 직전의 동작 하나보다 관찰하며 익힌 패턴을 떠올려 주세요.'] },
  E_ACTION_DISCLOSURE: { prompt: '화면 안내로 적이 다음에 할 행동이나 공격 내용을 알려주는 방식이 마음에 들 것 같나요?',
    essential: ['공격받을 위치나 방향만 표시하는 방식과는 구분해 주세요.'] },
  E_ATTACK_LOCATION: { prompt: '공격받을 위치·범위·방향을 게임이 미리 표시해 주는 방식이 마음에 들 것 같나요?',
    essential: ['이 표시만으로 적의 다음 행동 내용 전체를 알 수 있는 것은 아니에요.'] },
  E_X13_DC_PLATFORM: { category: 'game_control', appid: 588650,
    prompt: '횡스크롤 캐릭터를 움직이며 점프와 구르기를 직접 조절하는 방식이 마음에 들 것 같나요?' },
  E_X13_RQ_AIM: { category: 'game_control', appid: 692890,
    prompt: '1인칭으로 직접 조준·사격하며, 이동·점프·파워슬라이드로 탄막을 피하는 방식이 마음에 들 것 같나요?' },
  E_X13_MT_PLACEMENT: { category: 'game_control', appid: 1102190,
    prompt: '유닛 카드를 낼 층과 그 층의 앞뒤 위치를 골라 방어선을 만드는 플레이가 마음에 들 것 같나요?' },
};

export function questionScope(task) {
  if (task.kind === 'activity_group') return { category: 'activity', game_specific: false };
  if (task.kind === 'core_experience') return { category: 'game_core', game_specific: true, appid: task.question.appid };
  const copy = experience[task.question.id];
  if (copy?.appid) return { category: copy.category, game_specific: true, appid: copy.appid };
  const count = new Set(task.question.bindings?.filter(binding => binding.usable).map(binding => binding.appid)).size;
  return { category: copy?.category ?? (count > 1 ? 'shared_preference' : 'general_preference'), game_specific: false };
}

export function questionPresentation(task, index = 0) {
  const q = task.question, scope = questionScope(task);
  if (task.kind === 'activity_group') return null;
  const copy = task.kind === 'core_experience' ? core[q.appid] : experience[q.id];
  if (!copy) return null;
  const target = q.targets?.[index];
  return { schema_version: 'question-presentation/1', ...scope,
    title: copy.appid ? ({ 588650: 'Dead Cells', 692890: 'Roboquest', 1102190: 'Monster Train' })[copy.appid] : q.title ?? q.name,
    prompt: copy.targets?.[target?.facet_id] ?? copy.prompt ?? q.prompt,
    essential: [...(copy.essential ?? [])], details: [...(copy.details ?? [])] };
}
