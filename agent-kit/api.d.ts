export type Seat = 0 | 1 | 2 | 3 | 4;
export type Suit = 'S' | 'H' | 'D' | 'C';
export type Trump = Suit | 'N';
export type Rank = '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K' | 'A';
export type Card = `${Suit}${Rank}` | 'JK';
export interface Contract { suit: Trump; points: number }
export type Call = {kind:'card'; card:Card} | {kind:'first' | 'none'};
/** Policy output accepts jokerCall:false for an ordinary play. G emits the field only for a declared call. */
export interface Play { card:Card; suit?:Suit; jokerCall?:boolean }
export type Played = Play & {seat:Seat};
export interface Trick { number:number; winner:Seat; points:number; cards:Played[] }
export type Action =
  | {type:'pass'}
  | ({type:'bid'} & Contract)
  | {type:'discard'; cards:[Card,Card,Card]; contract?:Contract}
  | ({type:'friend'} & Call)
  | ({type:'play'} & Play);
export interface Observation {
  misdealCount?:number;
  phase:'bid'|'discard'|'friend'|'play'; seat:Seat; turn:Seat; dealNo:number;
  rules:{minBid:number; allowFirstFriend:boolean; allowFirstJokerCall:boolean; allowLastJoker:boolean; doubleMisdeal:boolean};
  hand:Card[]; counts:number[]; passed:boolean[]; bid:({seat:Seat} & Contract)|null;
  bidHistory:({seat:Seat; pass:true}|({seat:Seat} & Contract))[];
  declarer:Seat|null; friendKnown:boolean; friend:Seat|null; call:Call|null;
  selfRole:'unknown'|'declarer'|'friend'|'opposition';
  trick:Played[]; trickNo:number; playedTricks:Trick[];
  lastTrick:(Omit<Trick,'points'> & {points:number|null; finalPlay?:Played})|null;
  jokerPlayed:boolean; scores:(number|null)[]; captured:Card[][];
  knownKitty:Card[]; discarded:Card[];
  choices:{canPass:boolean; bids:Contract[]; discard:boolean; contracts:Contract[]; friends:Call[]; plays:Play[]};
}
export interface TurnRequest { apiVersion:1; seed:number; observation:Observation }
export interface MightyAgent {
  apiVersion:1; id:string; label:string; description:string;
  decide(request:TurnRequest):Action;
}

export type FriendReveal =
  | {kind:'none'}
  | {kind:'first'; trickNo:1; winner:Seat}
  | {kind:'card'; trickNo:number; playIndex:number; playedBy:Seat}
  | {kind:'result'};
/** Legacy replay view. New models implement the two methods on MightyModel below. */
export interface ObservationV2 extends Observation {
  firstSeat:Seat;
  auctionContract:({seat:Seat} & Contract)|null;
  finalContract:({seat:Seat} & Contract)|null;
  scoringVersion:string;
  friendReveal:FriendReveal|null;
}
/** Legacy replay envelope. For card-play callbacks use PlayObservations. */
export interface TurnRequestV2<Phase extends Observation['phase'] = Observation['phase']> {
  apiVersion:2; seed:number; observation:ObservationV2 & {phase:Phase};
}

export type StrategySituation = 'bid'|'discard'|'friend';
export type ModelRules = Observation['rules'] & {scoringVersion:string};
export type StrategyRules = ModelRules;
export interface StrategyChoices {
  bid:Pick<Observation['choices'], 'canPass'|'bids'>;
  discard:Pick<Observation['choices'], 'contracts'>;
  friend:Pick<Observation['choices'], 'friends'>;
}
export type StrategyObservations<S extends StrategySituation = StrategySituation> =
  Pick<ObservationV2, 'seat'|'firstSeat'|'dealNo'|'misdealCount'|'hand'|'counts'|'passed'|'bid'|'bidHistory'|
    'declarer'|'auctionContract'|'finalContract'|'knownKitty'|'discarded'> & {choices:StrategyChoices[S]};
export type StrategyArguments = {
  [S in StrategySituation]:[R:StrategyRules, observations:StrategyObservations<S>, situation:S]
}[StrategySituation];
export interface StrategyOutputs {
  bid:Extract<Action,{type:'pass'|'bid'}>;
  discard:{cards:[Card,Card,Card]; contract?:Contract; type?:'discard'};
  friend:Call & {type?:'friend'; seat?:never};
}
export type StrategyOutput = StrategyOutputs[StrategySituation];

export interface PlayObservations {
  misdealCount?:number;
  seat:Seat; hand:Card[];
  /** Only the declarer sees these cards. Both arrays are empty for all four other seats. */
  knownKitty:Card[]; discarded:Card[];
  bidHistory:Observation['bidHistory']; contract:Contract & {seat:Seat};
  call:Call; friendReveal:Exclude<FriendReveal,{kind:'result'}>|null;
  playedTricks:{winner:Seat; cards:Played[]}[]; trick:Played[];
  choices:{plays:Play[]};
}

/** The default export of a browser-ready S/P model file. */
export interface MightyModel {
  id:string; label:string; description:string;
  selectContractAction(...args:StrategyArguments):StrategyOutput;
  pickCardToPlay(R:ModelRules, observations:PlayObservations):Play;
}
/** Compatibility with TypeScript declarations for earlier S/P models. */
export type MightyAgentV2 = MightyModel & {apiVersion?:2};
export type AnyMightyAgent = MightyAgent | MightyAgentV2;
