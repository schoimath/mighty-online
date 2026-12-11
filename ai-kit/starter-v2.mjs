// A standalone S/P model. Each decision uses only this seat's observation.
export default {
  id:'split_starter',
  label:'두 단계 예제',
  description:'첫 공약을 부르고, 주공이 되면 노프렌드를 선언하고, 낼 수 있는 첫 카드를 냅니다.',
  selectContractAction(R, observations, situation) {
    switch (situation) {
      case 'bid':
        return !observations.bid && observations.choices.bids.length
          ? {type:'bid', ...observations.choices.bids[0]} : {type:'pass'};
      case 'discard':
        return {cards:observations.hand.slice(-3)};
      case 'friend':
        return {kind:'none'};
    }
  },
  pickCardToPlay(R, observations) {
    return observations.choices.plays[0];
  }
};
