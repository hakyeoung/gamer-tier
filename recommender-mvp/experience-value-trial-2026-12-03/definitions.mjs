// Synthetic hypotheses, authored before route execution; not observed preferences.
export const topics=[
 {id:'estate',anchor:262060,target:2062430,relation:'prior-4',control:'E_X18_BALL_CONTROL',
  prompt:'길드나 대장간의 시설 단계·영웅 요건 때문에 원하는 훈련을 바로 할 수 없었던 때를 떠올려 주세요. 시설을 발전시켜 다음 원정에서 훈련할 기술·장비의 선택지를 여는 과정 자체는 재미있었나요?',
  positive:'시설 접근 조건을 여는 준비를 즐긴다는 합성 가정. 공 조준 선호와 독립.',negative:'시설 발전 준비는 꺼리지만 원정의 다른 활동은 즐긴다는 합성 가정.',
  target_like:'정착지보다 실시간 공 조준·반사와 전투 구성 자체가 마음에 든다는 독립 가정.',target_avoid:'정착지 호감과 별개로 공 반사 경로 조준을 꺼린다는 독립 가정.'},
 {id:'environment',anchor:881100,target:3383040,relation:'prior-8',control:'E_X30_CITY_CONTROL',
  prompt:'가연성 물질이나 물·금속 주변의 화재·감전 위험을 보고, 그 반응을 이용하거나 피할 경로를 바꾼 장면을 떠올려 주세요. 물질의 반응을 파악해 전투 대응을 바꾸는 과정은 재미있었나요?',
  positive:'화재·감전 환경의 인과를 활용하는 재미를 기억한다는 합성 가정. 전체 물질 시뮬레이션으로 확대하지 않음.',negative:'환경 반응에는 관심이 없지만 Noita의 다른 활동을 즐긴다는 합성 가정.',
  target_like:'환경 반응 선호와 독립적으로 자동 콤보·함정·무기 제작의 전체 활동을 즐길 것이라는 가정.',target_avoid:'환경 반응 호감과 별개로 자동 콤보 중심 조작을 꺼린다는 독립 가정.'}
];
export const personas=[
 {id:'LL',recall:'like',memory:'remembered',target:'like'},
 {id:'LA',recall:'like',memory:'remembered',target:'avoid'},
 {id:'AL',recall:'avoid',memory:'remembered',target:'like'},
 {id:'AA',recall:'avoid',memory:'remembered',target:'avoid'},
 {id:'UL',recall:'unknown',memory:'uncertain_memory',target:'like'},
 {id:'NL',recall:'not_experienced',memory:'not_experienced',target:'like'}
];
// Narrow generic preferences are independent of recalled estate/environment enjoyment.
export const commonAnswers={
 E_ORIENTATION:'like',E_REALTIME:'like',E_TURN:'like',E_MANUAL:'like',E_AUTO_MOVE:'neutral',
 E_PREPARE:'neutral',E_RESPOND:'like',E_ACTION_DISCLOSURE:'like',E_ATTACK_LOCATION:'like',E_REDIRECT:'neutral',
 E_X18_FOLD_CONTROL:'like',E_X13_MT_PLACEMENT:'like',E_X13_DC_PLATFORM:'like',
 E_X18_WINDOW_CONTROL:'neutral',E_X23_MAHJONG_CONTROL:'unknown',E_X30_EMOTION_CONTROL:'unknown',
 E_BEAT:'unknown',E_BEAT_COMFORT:'uncertain'
};
// Explicit independent whole-activity hypotheses for the approved 30 games.
// Unknown is deliberate whenever this synthetic story supplies no whole-loop judgment.
export const coreHypotheses={
 250900:['unknown','직접 사격 선호는 있으나 던전 전체 활동 판단을 정하지 않음.'],
 1942280:['unknown','자동 공격 중 이동은 중립. 웨이브/상점 전체 호감은 미정.'],
 881100:['unknown','참고 전체 호감은 참고 선택에서만 사용. 후보 core를 회상으로 채우지 않음.'],
 247080:['unknown','박자 조작과 편안함을 판단할 합성 근거 없음.'],
 2379780:['like','독립적인 비목표 가정: 포커 족보·조커로 요구 점수를 맞추는 계산을 즐길 것으로 판단.'],
 646570:['like','독립적인 비목표 가정: 카드 덱·경로·의도를 고려하는 턴 전투를 즐길 것으로 판단.'],
 590380:['like','독립적인 비목표 가정: 예고 위치를 읽고 메카로 건물을 지키는 전술을 즐길 것으로 판단.'],
 262060:['unknown','참고 선택의 전체 호감과 후보의 직접 core 응답을 구별. 후보로서는 미정.'],
 266510:['unknown','덱이 만남을 만드는 모험과 액션의 전체 조합은 미정.'],
 1868140:['unknown','어획/식당의 이중 루프에 대한 합성 판단 없음.'],
 588650:['like','독립적인 비목표 가정: 플랫폼·구르기·무기 선택을 잇는 전진 활동을 즐길 것으로 판단.'],
 692890:['unknown','일인칭 조준·슬라이드 조합에 대한 판단 없음.'],
 1102190:['like','독립적인 비목표 가정: 층·앞뒤 방어선과 카드 전투 전체를 즐길 것으로 판단.'],
 2726450:['unknown','창 경계를 밀어 생존하는 전체 활동은 미정.'],
 2062430:['unknown','목표가 되는 주제에서만 독립 교차 조건으로 고정. 다른 주제에서는 미정.'],
 4314560:['like','독립적인 비목표 가정: 종이접기 위치 선택과 전투 보상 구성을 즐길 것으로 판단.'],
 2607060:['unknown','식민지 공급·병력 지휘의 전체 루프는 미정.'],
 4957110:['unknown','순서형 무공·대시·상점의 전체 조합은 미정.'],
 3444020:['unknown','마작 조합 행동 학습과 전체 보스전의 판단을 정하지 않음.'],
 3103780:['unknown','한 해 신룡 육성·먹이/성격·명령 전투의 전체 루프는 미정.'],
 2074480:['unknown','5턴 납부와 선원/화물 수익의 전체 판단 없음.'],
 3832490:['unknown','폴더/파일 목표와 Driver 구성의 전체 활동은 미정.'],
 2849680:['unknown','고정 포탑·핵무기·강화 분기의 전체 판단 없음.'],
 337320:['unknown','Beneath 타격·지하 진행의 전체 판단 없음.'],
 1970030:['unknown','감정 전환·세트 효과와 횡스크롤 활동의 전체 판단 없음.'],
 2097230:['unknown','은행 전리품·총격전의 전체 판단 없음.'],
 3383040:['unknown','목표가 되는 주제에서만 독립 교차 조건으로 고정. 다른 주제에서는 미정.'],
 4914600:['unknown','재료 격자·MSG 발동 구성의 전체 판단 없음.'],
 615120:['unknown','VR 장비·몸 회피·이동의 적합성 판단 없음.'],
 1125240:['unknown','VR 검격·막기·투척과 이동 편안함 판단 없음.']
};
export const rules={
 budget:12,activity_answer:'no_focus',intervention:'first Fine question after any initial B-Choice; otherwise first question',
 C_selection:'topic.anchor + pre-reviewed one-hop relation only; no recall response or hidden profile access',
 B_priority:{like:true,avoid:false,neutral:false,unknown:false,not_experienced:false,unclear:false},
 negative_handling:'No candidate exclusion or response inference; ordinary Fine fallback remains available.',
 followup:'Among current Fine candidates, preserve Fine order and choose first task covering a remaining question-resolvable target blocker; otherwise unchanged Fine.',
 sensitivity:'matched-order: B/C use identical target priority regardless of recall; A unchanged; reported separately from main 72.',
 K0:'All candidate core responses unknown, including every non-target; control/shared answers unchanged.',
 K1:'30-game answer table fixed independently from recall; only directly exposed slots written to engine.',
 recurrence:'Unknown is recorded once; never retry or turn it into like. Recall is sidecar only, consumes one planner exposure.',
 primary_conclusion:'C receives the preselected one-candidate target from the approved relation, not a general 30-game search oracle.'
};
