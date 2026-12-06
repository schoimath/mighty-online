import {botDecision, policyPlay} from '../engine.js';
import {protectPartner} from '../lab/partnership-policy.js';
import {withTableStrategy, tableStrategyView, tablePlayView, modelOutput} from '../lab/table-strategy.js?v=1.2.20261206232759';

function choose(observation) {
  return withTableStrategy(observation, view => ({action:botDecision(protectPartner(view), policyPlay)})).action;
}

export default {
  id:'heuristic',
  label:'협력형',
  description:'팀원이 이길 때 점수를 보태고 위험한 점수 카드를 관리합니다.',
  selectContractAction(R, observations, situation) {
    return modelOutput(choose(tableStrategyView(R, observations, situation)));
  },
  pickCardToPlay(R, observations) {
    return modelOutput(choose(tablePlayView(R, observations)));
  }
};
