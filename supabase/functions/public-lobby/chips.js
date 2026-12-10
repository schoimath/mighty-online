import {operateHand, publicHandReceipt, startPublicLobbyHand} from '../chip-hand/hand.js';
import {repository} from '../chip-hand/handler.js';

export function lobbyChips(url, publicKey, serviceKey, send = fetch) {
  const db = repository(url, publicKey, serviceKey, null, send);
  return {
    start:spec => startPublicLobbyHand(spec, db),
    async read(handId) {
      const row = await db.read(handId);
      if(!row)return null;
      const receipt=publicHandReceipt(row);
      if(row.state.lastSeatInput)receipt.humanInput=Object.fromEntries(row.seats.flatMap((id,i)=>
        id && Number.isFinite(row.state.lastSeatInput[i]) ? [[id,row.state.lastSeatInput[i]]] : []));
      // Internal to the lobby. Account IDs are never added to a spectator view.
      if(row.settled && receipt.game.result)receipt.emptyAccounts=row.seats.filter((id,i)=>
        id && Number.isSafeInteger(receipt.seatBalances[i]) && receipt.seatBalances[i]<=0);
      return receipt;
    },
    async leave(handId, accountId, finishIfAlone = false) {
      await operateHand({op:'leave', handId, finishIfAlone}, accountId, db);
    },
    setting(handId, proof, key, value) {
      if (key !== 'pace') throw new Error('테이블 설정을 확인해 주세요.');
      if (!proof.effectId) throw new Error('테이블 설정 요청을 확인해 주세요.');
      const guarded = repository(url,publicKey,serviceKey,null,send,proof.effectId);
      return operateHand({op:'room-pace', handId, term:proof.controlTerm, credential:proof.controlKey,
        pace:value}, proof.controllerId, guarded);
    }
  };
}
