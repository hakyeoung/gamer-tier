// Analysis-only comparison vocabulary. Frozen before any candidate rankings.
// These are not runtime feature packets or preference-transfer rules.
export const version='comparison-draft/1';
export const seed='feature-discovery-design-2026-12-03-v1';
export const questionKeys={
 E_MANUAL:'control.manual_move_attack',E_AUTO_MOVE:'control.auto_attack_move',E_REALTIME:'time.realtime',E_TURN:'time.turn',E_BEAT:'time.beat',
 E_PREPARE:'prepare.risk_before_entry',E_RESPOND:'response.available_means',E_LIMIT_ACTION:'tactics.limit_enemy_actions',E_REDIRECT:'tactics.redirect_forecast',
 E_ATTACK_CUE:'information.attack_cue',E_PATTERN_PREDICTION:'information.learned_pattern',E_ACTION_DISCLOSURE:'information.action_disclosure',E_ATTACK_LOCATION:'information.attack_location'
};
// Same predicate occurring in several groups/bindings is one counting unit.
export const groupClaims={
 cards:{affects_play:'activity.card_configuration',build_deck:'activity.card_configuration'},
 dive_food:{dive:'activity.dive_capture',realtime_dive:'time.realtime',restaurant:'activity.capture_to_restaurant'},
 expedition:{campaign_management:'progress.campaign_management',expedition_stress:'activity.expedition_stress',prepare_party:'prepare.party',prepare_provisions:'prepare.supplies',train_skills:'growth.learn_before_expedition'},
 physical_environment:{use_environment:'environment.material_terrain'},
 positions:{position_response:'tactics.position_intervention',turns:'time.turn'},
 realtime_combat:{direct_combat:'control.manual_move_attack',live_timing:'time.realtime'},
 realtime_dungeon:{active_time:'time.realtime',generated_area:'activity.generated_area_explore'},
 rhythm:{beat_timing:'time.beat',dungeon_battle:'activity.rhythm_dungeon'},
 score:{score_build:'activity.conditional_score_composition',score_target:'activity.conditional_score_composition'},
 turncombat:{turns:'time.turn'},
 waves:{automatic_fire:'control.auto_attack_move',shop:'growth.shop_between_waves',survive_waves:'activity.wave_survival',wave_timing:'time.realtime'}
};
export const bridgeUnits={
 'prior-1':{keys:['growth.shop_between_waves','activity.wave_survival'],core:true,family:'wave_loop'},
 'prior-2':{keys:['control.manual_move_attack','time.realtime'],core:true},
 'prior-3':{keys:['time.turn'],core:true},
 'prior-4':{keys:['progress.facility_access'],core:false,family:'between_challenge_progress'},
 'prior-5':{keys:['tactics.position_intervention'],core:true},
 'prior-6':{keys:['tactics.defense_positioning'],core:true},
 'prior-7':{keys:['growth.combat_preparation'],core:false,family:'between_combat_growth'},
 'prior-8':{keys:['environment.fire_electric_response'],core:true},
 'prior-9':{keys:['activity.conditional_score_composition'],core:true},
 'prior-10':{keys:['growth.combat_preparation'],core:false,family:'between_combat_growth'},
 'prior-16':{keys:['control.available_means_switch'],core:true},
 'new-1':{keys:['control.auto_attack_move','time.realtime'],core:true},
 'new-2':{keys:['control.auto_attack_move','time.realtime'],core:true},
 'new-3':{keys:['progress.interrun_access'],core:false,family:'between_challenge_progress'},
 'new-8':{keys:['planning.noncombat_deadline'],core:true}
};
export const labels={
 'control.manual_move_attack':'이동과 공격을 직접 조작', 'control.auto_attack_move':'자동 공격 중 직접 이동',
 'time.realtime':'실시간 진행에 반응','time.turn':'전투 차례별 행동 선택','time.beat':'필수 박자 동기화',
 'activity.card_configuration':'카드/덱 구성을 바꿔 이후 진행에 반영','activity.generated_area_explore':'변화하는 던전/동굴 탐색',
 'tactics.position_intervention':'위치 변경으로 전장 위협/행동에 개입','activity.wave_survival':'웨이브를 생존하며 진행',
 'growth.shop_between_waves':'웨이브 사이 구매로 구성 변경','progress.facility_access':'시설 발전으로 후속 수단 접근',
 'growth.combat_preparation':'전투 전/사이 성장 선택','environment.fire_electric_response':'화재·감전 환경 반응 대응',
 'tactics.defense_positioning':'위치를 지정해 방어 구성','activity.conditional_score_composition':'보조 효과와 조합으로 요구 점수 구성',
 'control.available_means_switch':'사용할 전투 수단을 변경','progress.interrun_access':'도전 밖 누적 접근권',
 'planning.noncombat_deadline':'비전투 진행 기한 안에 목표 준비'
};
// Exact typed D4 tuples only; do not infer missing purchase/replace operations.
export const operationAliases={
 'acquire|skill|before_expedition,campaign_management|available_actions_change':'growth.learn_before_expedition',
 'acquire|item,weapon|between_waves,shop|composition_change':'growth.shop_between_waves'
};
// More specific common predicate replaces its broader duplicate in that pair.
export const dominance=[
 ['prepare.party','prepare.risk_before_entry'],['prepare.supplies','prepare.risk_before_entry'],
 ['activity.conditional_score_composition','activity.card_configuration'],
 ['progress.facility_access','progress.interrun_access'],
 ['progress.facility_access','native.persistence.content_access|run>run']
];
export const policy={
 S1:'number of distinct confirmed matched predicate roots; no preference or rarity weights',
 S2:'diagnostic lexicographic tuple (matched families with bilateral D1-D3/explicit core bridge certificate, all matched families); growth/persistence operation multiplicity capped by family',
 S2_limit:'D1-D3 evidence is an importance proxy, not proof that D4/D5 are unimportant. Proxy and family-cap effects reported separately; not adopted.',
 partial:'not in S1 score; partial-support matches reported separately; unknown/not-recorded never zero-evidence of absence',
 multi:'union of distinct roots over direct reference-candidate comparisons; sum/max/repeat reported as alternatives',
 bridges:'only direct reviewed edges; predicate label is NOT a global game membership, no transitive closure',
 typed:'exact action,target-set,phase-set,result-type-set or typed state tuple only; equality of class is not equality of cost, rules, or enjoyment',
 ties:'dense score rank retained; reproducible seed hash for within-tie diagnostic order; no text length/catalog position tie break',
 unknown:'absent global row is unassessed; typed parameter differences stored separately; no inferred global negative'
};
