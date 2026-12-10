import {clearGame, displayedScoringVersion, renderGame, rulesContent, updateGameClocks, updateGamePace, updateSeatBalances} from './game-ui.js';
import {botTurnDelay, normalizeGameSpeed, paceMultiplier} from './table-timing.js';
import {createNextRoundTimer} from './next-round.js';
import {handSeries, seriesFromBoard} from './table-series.js';
import {hostRoom, joinRoom, normalizeRoomCode} from './network.js';
import {canWatchAfterHostFailure, listPublicRooms, readPublicHand, reserveDirectoryRoom, watchDirectoryRoom} from './public-directory.js';
import {subscribeDirectoryEvents} from './directory-events.js';
import {lobbyCredential, mayConfirmPublicDeal, openPublicLobby, requestPublicLobby} from './public-lobby-client.js';
import {renderPublicTables, renderPublicAudience, publicTableName} from './public-room-ui.js';
import {hostBackups, validBackup} from './host-transfer.js';
import {chatText, setupChat} from './chat.js';
import {clearDeviceChat} from './chat-device.js';
import {createRoomChatStore} from './room-chat-store.js';
import {createRoomChatRelay} from './room-chat-relay.js';
import {DEFAULT_TABLE_RULES as DEFAULT_RULES} from './table-deal.js';
import {modelLabel, modelSettings, modelSummary, roomModelOption} from './model-picker.js';
import {VERSION} from './release.js';
import {rememberRoom, roomPreferences} from './room-preferences.js';
import {accountClient} from './account-client.js';
import {tablePresence,settledWithoutChips,bustNotice} from './table-presence.js';
import {nicknameError} from './nickname.js';
import {setupChipLeaderboard} from './chip-leaderboard.js';
import {setupAccountUI} from './account-ui.js';
import {createPersonalReplayRecorder} from './personal-replay-recorder.js';
import {createLocalReplayLibrary, openLocalReplayLibrary, closeLocalReplayLibrary} from './local-replay-library.js';
import {openPersonalReview,openPublicReview} from './practice-review-ui.js';
import {createReplayVault} from './replay-vault-client.js';
import {openReplayVault,closeReplayVault} from './replay-vault-ui.js';
import {accountIdValid, callChipService, chipManifest, consentWindow, followChipHand, offeredSeat} from './chip-play.js';

const $ = id => document.getElementById(id);
const chipLeaderboard = setupChipLeaderboard($('chip-leaderboard'), accountClient);
if ($('release-version')) $('release-version').textContent = 'v' + VERSION;
const escape = text => String(text ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icons = {
  user:'<circle cx="12" cy="8" r="3.3"/><path d="M5 20a7 7 0 0 1 14 0"/>',
  users:'<circle cx="9" cy="8" r="3"/><path d="M3 19a6 6 0 0 1 12 0M16 5.5a3 3 0 0 1 0 5.5M18 14a5 5 0 0 1 3 5"/>',
  cards:'<path d="m8 4-3 1a2 2 0 0 0-1.4 2.4l2.2 10a2 2 0 0 0 2.4 1.5"/><rect x="9" y="4" width="11" height="16" rx="2"/><path d="m14.5 9 2 3-2 3-2-3z"/>',
  flag:'<path d="M5 21V4c5-4 9 4 15 0v10c-6 4-10-4-15 0"/>',
  pluscards:'<path d="m8 4-3 1a2 2 0 0 0-1.5 2.4l2.4 11a2 2 0 0 0 2.2 1.5"/><rect x="8" y="3" width="13" height="18" rx="2.4"/><path d="M11.5 12h6m-3-3v6"/>',
  door:'<path d="M12 4h7a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-7M3 12h11m-4-4 4 4-4 4"/>',
  doorplus:'<path d="M6 5h13v14H6zM9 12h7m-3.5-3.5v7"/>',
  key:'<circle cx="8" cy="9" r="4"/><path d="m11 12 7 7 3-3m-5 1 2-2"/>',
  bot:'<rect x="3" y="7" width="18" height="13" rx="4"/><path d="M12 7V4m-4 8h.1M16 12h.1M9 16h6M1 12v3m22-3v3"/><circle cx="12" cy="3" r="1"/>',
  play:'<path d="m8 4 11 8-11 8z"/>', chevron:'<path d="m7 10 5 5 5-5"/>'
};
document.querySelectorAll('[data-icon]').forEach(el => {
  el.innerHTML = '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24">' + icons[el.dataset.icon] + '</svg>';
});

const tableName = name => nicknameError(name) ? '플레이어' : name.trim();
let nickname = '플레이어';
try { nickname = tableName(localStorage.getItem('mighty-nickname')); } catch {}
function saveName(name) {
  nickname = name;
  $('profile-name').textContent = name;
  try { localStorage.setItem('mighty-nickname',name); } catch {}
}
saveName(nickname);

let authority = null;
let transport = null;
let snapshot = null;
let mode = 'lobby';
let generation = 0;
let practiceTurnTimer, botDueAt = null, toastTimer;
let botWorker = null;
let settingAnalysis = null;
let workerUnavailable = false;
let pendingConnect = null;
let dialogRevision = 0;
let roomCode = '';
let watchOnlyRoom = null;
let publicListing = null;
let publicLobby = null, publicOffer = null, publicModalPause = null;
const directoryReleases = new Map();
let backups, backupTicket, reconnecting, restoreTimer, memberKey;
let missingPeers = new Set();
let publicReader = null, inheritedHand = null;
let pausedAfterTransfer = null;
let directoryScan = null;
let directoryTimer;
let stopDirectoryEvents = null, directoryConnected = false, directoryChanged = false;
let directoryLastRead = -Infinity;
let listedRooms = [];
const chat = setupChat(sendChat);
let chatRoomId = null;
const roomChat = createRoomChatRelay({chat, peers:() => authority?.connections.keys() ?? [],
  sendPeer:(id,packet) => transport?.send(id,packet), sendHost:packet => transport?.send(packet),
  accountId:() => accountClient.state.user?.id});
const roomAccounts = new Map();
const chipRequest = payload => callChipService(accountClient, payload);
let chipReader = null, preparing = null, acceptedOffer = null, resumeHand = null;
let activeRead = null, activeTimer, settlingHand = null;
let leavingGeneration = null;
let departureHand = null, departureTimer;
let paceRequest = null;
let lastAccount = null, settledChipHand = null;
let lastSessionId=null,shownSessionNotice=null;
const idleNotice='3분 동안 입력이 없어 로비로 돌아왔습니다.';
const onlineTable=()=>['public','host','guest','spectate','resume'].includes(mode);
const presence=tablePresence(key=>{if(generation===key)void autoLeaveTable(idleNotice);});
for(const type of ['pointerdown','pointermove','keydown','wheel','touchstart','input']){
  document.addEventListener(type,e=>{if(e.isTrusted)presence.input();},{capture:true,passive:true});
}
const verifyLogin=()=>{if(!document.hidden)void accountClient.checkGameSession().catch(()=>{});};
setInterval(verifyLogin,20000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden){presence.check();verifyLogin();}});
let accountUI;
const replayOwner = () => accountClient.state.user?.id ?? null;
const localReplays = createLocalReplayLibrary();
const personalRecorder = createPersonalReplayRecorder(localReplays,replayOwner,() =>
  toast('기기 저장 공간에 리플레이를 남기지 못했어요. 브라우저 저장 설정과 남은 공간을 확인해 주세요.'));
let personalDialog = null;
const replayVault=createReplayVault(accountClient);
function showSavedReview(record,owner,publicAllowed=false) {
    const publicView=record?.kind==='official-public';
    if (owner!==replayOwner() || (publicView ? !publicAllowed : !owner) || personalDialog?.open) return;
    const portal = document.createElement('div');
    portal.className = 'g-screen';
    portal.style.display = 'contents';
    document.body.append(portal);
    try {
      const dialog = publicView ? openPublicReview(portal,record) : openPersonalReview(portal,record);
      if (!dialog) { toast('이 리플레이를 열 수 없어요.'); portal.remove(); return; }
      personalDialog = dialog;
      dialog.addEventListener('close',() => {
        if (personalDialog === dialog) personalDialog = null;
        portal.remove();
      },{once:true});
    } catch {
      portal.remove();
      toast('이 리플레이를 열 수 없어요.');
    }
}
function showReplayVault(start) {
  const owner=replayOwner();
  return openReplayVault({vault:replayVault,getOwner:replayOwner,start,
    onReview:record=>showSavedReview(record,owner,true),
    onLogin:()=>accountUI.open('로그인하면 내 최고 5판과 계정 보관함을 볼 수 있어요.')});
}
$('hall-replays-btn').onclick=()=>showReplayVault('hall');
$('local-replays-btn').onclick = async () => {
  const owner = replayOwner();
  if (!owner) { accountUI.open('로그인하면 이 브라우저에 저장한 내 대국을 다시 볼 수 있어요.'); return; }
  await personalRecorder.flush();
  if (owner !== replayOwner()) return;
  openLocalReplayLibrary(localReplays,replayOwner,record=>showSavedReview(record,owner),{
    bookmark:(account,handId)=>replayVault.bookmark(account,handId),openBookmarks:()=>showReplayVault('bookmarks'),
    savedIds:async account=>(await replayVault.mine(account)).bookmarks.map(row=>row.handId)
  });
};
const nextRound = createNextRoundTimer({
  onStart:key => key === resultKey() ? startRound() : false,
  onError:error => toast(error.message),
  onChange:state => {
    if (!state || state.key !== resultKey()) return;
    if (mode === 'host') {
      for (const id of authority.connections.keys()) {
        transport.send(id, {type:'next-round', nextRound:state, sentAt:Date.now()});
      }
    }
    // Result rendering can start this clock. Finish that render before updating its controls.
    queueMicrotask(() => { if (state.key === resultKey()) draw(); });
  }
});

function resultKey() {
  if (departureHand || !authority || missingPeers.size ||
      (mode === 'host' && !roomAccounts.get(null)) || snapshot?.game?.phase !== 'result' || snapshot.scoreboard?.complete) return null;
  return snapshot.chipHandId || `practice-${generation}-${snapshot.scoreboard.rounds}`;
}

function receivedCountdown(state, handId, sentAt) {
  if (!state || state.key !== handId) return null;
  if (state.status !== 'running') return state;
  if (!Number.isFinite(state.deadline) || !Number.isFinite(sentAt)) return null;
  // A guest's device may use a different clock from the host.
  return {...state, deadline:Date.now() + Math.max(0, state.deadline - sentAt)};
}

function setActiveHand(handId) {
  resumeHand = handId;
  $('active-chip-hand').hidden = !handId;
}

function scheduleActiveLookup() {
  clearTimeout(activeTimer);
  const waitingRoom = ['host','guest','public'].includes(mode) && (!snapshot?.game || snapshot.game.result);
  if (!resumeHand || document.hidden || (mode !== 'lobby' && !(settlingHand && waitingRoom))) return;
  activeTimer = setTimeout(refreshActiveHand, settlingHand?.delay ?? 20000);
}

function lookupActiveHand() {
  const userId = accountClient.state.user?.id;
  if (!userId) return Promise.resolve(null);
  if (activeRead) return activeRead.promise;
  const read = {};
  activeRead = read;
  const current = () => activeRead === read && accountClient.state.user?.id === userId;
  read.promise = (async () => {
    let {handId} = await chipRequest({op:'active'});
    if (!current()) return null;
    if (handId !== null && !accountIdValid(handId)) throw new Error('진행 중인 판을 확인하지 못했습니다.');
    const waiting = settlingHand;
    if (waiting?.allBots && waiting.handId === handId && !document.hidden) {
      // The server has accepted this player's departure. Advance its AI-only
      // hand in bounded batches even after the room directory entry is gone.
      const data = await chipRequest({op:'view', handId});
      if (!current()) return null;
      if (data.handId === handId && data.game?.result) handId = null;
    }
    setActiveHand(handId);
    if (waiting && waiting.handId !== handId) {
      settlingHand = null;
      accountClient.refreshWallet().catch(error => toast(error.message));
      if (mode === 'lobby') refreshDirectory();
      toast('이전 판의 칩 정산이 끝났습니다.');
    } else if (waiting) waiting.delay = waiting.allBots ? 1200 : 12000;
    return handId;
  })().catch(error => {
    if (current() && settlingHand) settlingHand.delay = Math.min(30000, settlingHand.delay * 2);
    throw error;
  }).finally(() => {
    if (activeRead === read) { activeRead = null; scheduleActiveLookup(); }
  });
  return read.promise;
}

function refreshActiveHand() {
  lookupActiveHand().catch(() => {});
}

function endReplacedVisit(){
  // Remaining private-table peers can take over their last confirmed backup.
  if(mode==='host' && backups?.size){publicListing?.stop();publicListing=null;}
  stopSession();
}
function onAccount(state) {
  if (mode === 'practice' && snapshot?.game) updateSeatBalances($('game'), practiceSeatBalances(state));
  if (!state.ready) return;
  const id = state.user?.id ?? null;
  if(state.sessionNotice && shownSessionNotice!==state.sessionNotice){
    shownSessionNotice=state.sessionNotice;
    if(onlineTable())endReplacedVisit();
    systemNotice(state.sessionNotice);
  }
  if(!state.sessionNotice)shownSessionNotice=null;
  if(id && id===lastAccount && state.sessionId && lastSessionId && state.sessionId!==lastSessionId && onlineTable()){
    endReplacedVisit();systemNotice('같은 계정으로 다시 로그인하여 이전 테이블에서 나왔습니다.');
  }
  lastSessionId=state.sessionId??null;
  if(id && onlineTable() && snapshot?.seat>=0 && !snapshot.spectator && !snapshot.game && Number.isSafeInteger(state.balance) && state.balance<=0)
    void autoLeaveTable('칩 잔액이 0 이하가 되어 로비로 돌아왔습니다.');
  if (id && nickname !== tableName(state.user.nickname)) saveName(tableName(state.user.nickname));
  if (id === lastAccount) return;
  personalDialog?.close();
  closeReplayVault();
  closeLocalReplayLibrary();
  personalRecorder.forget();
  clearTimeout(activeTimer);
  activeRead = settlingHand = null;
  setActiveHand(null);
  if ($('modal').open && $('confirm-hand-leave')) closeModal();
  if ((mode === 'public' && id !== publicLobby.account) || (lastAccount && ['host','guest','resume'].includes(mode))) {
    if (mode === 'host' && backups?.size) { publicListing?.stop(); publicListing=null; }
    stopSession('계정이 바뀌어 테이블에서 나왔습니다.');
  }
  if (chatRoomId) chat.enterRoom(chatRoomId,id);
  lastAccount = id;
  refreshActiveHand();
}

async function mayPlay() {
  await accountClient.ready;
  if (!accountClient.state.user) {
    accountUI.open('이메일 인증과 로그인 후 칩 대국에 참가할 수 있습니다.');
    return false;
  }
  try {
    const {balance, error} = await accountClient.refreshWallet();
    if (Number.isSafeInteger(balance) && balance > 0) return true;
    if (balance == null && error) { toast(error); return false; }
    toast('칩 잔액이 0 이하이면 새 판에 참가할 수 없습니다. 한국시간 다음 날 100칩으로 복구됩니다.');
  } catch (error) { toast(error.message); }
  return false;
}

function practiceSeatBalances(state) {
  return snapshot.players.map((_, seat) => seat === snapshot.seat && state.user ? state.balance : null);
}

function serverOnlySnapshot(data) {
  const sameHand = snapshot?.chipHandId === data.handId;
  const listed = listedRooms.find(room => room.code === data.room && room.phase === 'playing' && room.liveHandId === data.handId);
  const series = data.series ?? (sameHand ? snapshot.series ?? seriesFromBoard(snapshot.scoreboard, Boolean(snapshot.game?.result)) : null)
    ?? handSeries(listed?.roundNumber, listed?.roundLimit);
  const scoreboard = sameHand && (!data.game.result || snapshot.game?.result)
    ? snapshot.scoreboard : undefined;
  return {chipHandId:data.handId, seat:data.seat, spectator:data.seat < 0, pace:data.pace, scoreboard, series,
    players:data.names.map((name, i) => ({name, bot:data.bots[i], modelId:data.models[i]})),
    rules:data.game.rules, game:data.game};
}

function trackChipHand(handId, initial = null, hintRevision) {
  if (chipReader?.handId === handId) { chipReader.wake(hintRevision); return; }
  chipReader?.close();
  const watch = mode === 'spectate' || !accountClient.state.user || (mode !== 'resume' &&
    (authority ? authority.hostSeat < 0 && inheritedHand === handId : snapshot?.spectator));
  const participantOwner = watch || mode === 'practice' ? null : replayOwner();
  let lastSeatBalance, lastSeenRevision;
  const reader = followChipHand(chipRequest, handId, watch ? 'watch' : 'view', (data, balancesOnly, settingsOnly) => {
    if (reader !== chipReader) return;
    if (!balancesOnly && !settingsOnly) personalRecorder.accept(participantOwner,data);
    const timed = data.lastTimedAction;
    if (lastSeenRevision !== undefined && !data.game.result && data.seat >= 0 &&
        timed?.seat === data.seat && timed.revision > lastSeenRevision) {
      toast('시간이 지나 AI가 이번 차례를 대신했습니다.', 2500);
    }
    lastSeenRevision = data.revision;
    if (!data.game.result && data.seat >= 0 && resumeHand !== handId) {
      activeRead = settlingHand = null;
      setActiveHand(handId);
    }
    if (data.game.result && resumeHand === handId) {
      activeRead = settlingHand = null;
      setActiveHand(null);
    }
    const ownBalance = data.seatBalances?.[data.seat];
    if (!data.game.result && Number.isSafeInteger(ownBalance) && ownBalance !== lastSeatBalance) {
      lastSeatBalance = ownBalance;
      if (accountClient.state.user && accountClient.state.balance !== ownBalance) {
        accountClient.refreshWallet().catch(error => toast(error.message));
      }
    }
    if (balancesOnly || settingsOnly) {
      if (snapshot?.chipHandId === handId) {
        updateSeatBalances($('game'), data.seatBalances);
        if (settingsOnly) {
          if (mode === 'host' && authority.syncChipHand(data)) {
            broadcastTableSettings(handId, data.revision);
            backups?.share();
          }
          snapshot.pace = data.pace;
          paintTableSettings(reader, data);
        }
      }
      return;
    }
    if (data.game.result && settledChipHand !== handId) {
      settledChipHand = handId;
      if (mode === 'public') publicLobby?.wake();
      if (accountClient.state.user) accountClient.refreshWallet().catch(error => toast(error.message));
    }
    if(participantOwner && replayOwner()===participantOwner && settledWithoutChips(data)){
      void autoLeaveTable(bustNotice(data));return;
    }
    if (mode === 'resume' || mode === 'spectate') {
      snapshot = serverOnlySnapshot(data);
    }
    if (mode === 'host' && authority.syncChipHand(data)) publish();
    else draw();
  }, error => toast(error.message), initial, {
    publicTable:() => mode === 'public',
    isVisible:() => !document.hidden
  });
  chipReader = reader;
  reader.start();
}

function broadcastTableSettings(handId, revision) {
  for (const id of authority.connections.keys()) {
    transport?.send(id, {type:'table-pace', handId, pace:authority.pace, revision});
  }
}

function pendingPace(reader) {
  return paceRequest && paceRequest.reader === reader ? paceRequest.value : null;
}

function paintTableSettings(reader, settings) {
  updateGamePace($('game'), settings.pace, pendingPace(reader));
  if (reader) updateGameClocks($('game'), reader.current?.seatTimeBanks, reader.localTurnDeadline, reader.localThinkingDeadline);
}

async function changeTablePace(value) {
  const reader = chipReader;
  if (normalizeGameSpeed(value) !== value ||
      preparing || !snapshot?.game || snapshot.scoreboard?.complete) return;
  if (mode === 'public') {
    if (!snapshot.isHost || paceRequest) return;
    const request = {reader,value};
    paceRequest = request;
    paintTableSettings(reader, reader?.current ?? snapshot);
    try {
      await savePublicSetting('pace', value);
      if (reader && chipReader === reader) await reader.refresh();
    } catch (error) {
      if (mode === 'public' && reader === chipReader) toast(error.message);
    } finally {
      if (paceRequest === request) paceRequest = null;
      if (mode === 'public' && reader === chipReader) paintTableSettings(reader,reader?.current?.game.result ? snapshot : reader?.current ?? snapshot);
    }
    return;
  }
  if (mode === 'practice' || (mode === 'host' && authority.round?.result)) {
    const previous = authority.pace;
    authority.setPace(value);
    if (mode === 'practice' && botDueAt !== null) {
      const remaining = Math.max(0, botDueAt - performance.now());
      schedulePracticeBot(remaining * paceMultiplier(value) / paceMultiplier(previous));
    }
    snapshot.pace = value;
    if (mode === 'host') {
      broadcastTableSettings(snapshot.chipHandId, snapshot.chipRevision);
      backups?.share();
    }
    rememberRoom({pace:value});
    paintTableSettings(reader, snapshot);
    return;
  }
  if (!reader || reader.handId !== snapshot.chipHandId || reader.current?.game.result ||
      paceRequest?.reader === reader || !(mode === 'host' || (mode === 'resume' && reader.current?.publicGame))) return;
  const request = {reader, value};
  paceRequest = request;
  paintTableSettings(reader, reader.current);
  try {
    if (inheritedHand === reader.handId && mode === 'host') {
      const store = roomChat.archive;
      const data = await chipRequest({op:'room-pace',handId:reader.handId,
        term:store.term,credential:store.credential,pace:value});
      if (authority && chipReader === reader) {
        authority.syncChipHand(data); broadcastTableSettings(reader.handId,data.revision);
        publicReader?.wake(data.revision);
        rememberRoom({pace:authority.pace});
        publish();
        // Room control returns a spectator projection. Refresh this seat's own
        // view to pick up the new timer without replacing its private hand.
        await reader.refresh();
      }
    } else {
      await reader.changePace(value);
      if (chipReader === reader && reader.current?.pace === value) rememberRoom({pace:value});
    }
  } catch (error) {
    if (chipReader === reader) toast(error.message);
  } finally {
    if (paceRequest === request) paceRequest = null;
    if (chipReader === reader) paintTableSettings(reader, authority?.round?.result ? authority : reader.current);
  }
}

function startHostChat(code,id,{store} = {}) {
  const archive = store ?? createRoomChatStore(accountClient,code,id ?? undefined);
  chatRoomId = archive.id;
  return roomChat.startHost(archive);
}
function deliverRoomHistory(id) {
  roomChat.greet(id);
}
function resetRoomChat() {
  roomChat.reset();
  chatRoomId = null;
  chat.reset();
}
function broadcastChat(seat, text, senderId, requestId) {
  const name = authority?.nameFor(senderId);
  if (!name || !chatText(text)) return Promise.resolve(false);
  const account = senderId === null ? accountClient.state.user?.id : roomAccounts.get(senderId);
  return roomChat.persist(seat,name,text,senderId,account || 'observer:'+name,requestId);
}
function handleRoomChatPacket(id, packet) {
  if (packet?.type !== 'chat-send') return false;
  const link = transport;
  const requestId = packet.requestId ?? crypto.randomUUID();
  void broadcastChat(authority.seatFor(id),packet.text,id,requestId).then(ok => {
    if (!ok) throw new Error();
  }).catch(() => {
    if (link && link === transport) link.send(id,packet.requestId
      ? {type:'chat-failed',requestId}
      : {type:'error',message:'채팅을 저장하지 못했습니다. 다시 보내 주세요.'});
  });
  return true;
}
function sendChat(text, requestId) {
  if (mode === 'public') return publicLobby.send('chat',{text,requestId}).then(() => true);
  if (mode === 'host') return broadcastChat(authority.hostSeat,text,null,requestId);
  return mode === 'guest' && roomChat.sendGuest(text,requestId);
}

function toast(message, duration = 4500) {
  clearTimeout(toastTimer);
  $('notice').textContent = message;
  $('notice').hidden = false;
  toastTimer = setTimeout(() => { $('notice').hidden = true; }, duration);
}

function showScreen(screen) {
  presence.sync(onlineTable() && (screen==='game'||screen==='room') ? generation : null);
  for (const name of ['lobby','room','game']) $(name).hidden = screen !== name;
  if (screen === 'lobby' && !document.hidden) chipLeaderboard.refresh();
  $('site-header').hidden = $('site-footer').hidden = screen === 'game';
  $('profile-btn').disabled = screen !== 'lobby';
  $('community-open').hidden = $('developer-contact').hidden = screen !== 'lobby';
}

function pauseDirectory() {
  clearTimeout(activeTimer);
  stopDirectoryEvents?.();
  stopDirectoryEvents = null;
  directoryConnected = directoryChanged = false;
  directoryLastRead = -Infinity;
  clearTimeout(directoryTimer);
  directoryScan?.abort();
  directoryScan = null;
}

function trackDirectoryRelease(code, closing) {
  if (!publicSlotFromCode(code)) return;
  const released = Promise.allSettled([directoryReleases.get(code), closing]);
  directoryReleases.set(code,released);
  released.then(() => {
    if (directoryReleases.get(code) !== released) return;
    directoryReleases.delete(code);
    if (mode === 'lobby' && !pendingConnect) { pauseDirectory(); refreshDirectory(); }
  });
}
function releaseUnusedRoom(store, code) {
  trackDirectoryRelease(code,watchDirectoryRoom(accountClient,{store,getSummary:()=>null}).close());
}

function queueDirectoryChange() {
  if (mode !== 'lobby' || pendingConnect || document.hidden || directoryChanged) return;
  directoryChanged = true;
  if (!directoryScan) scheduleDirectoryRead();
}

function scheduleDirectoryRead(idleDelay) {
  clearTimeout(directoryTimer);
  // A burst of seat changes needs one fresh list. A change during a read
  // needs another read, as it may have arrived after the server's snapshot.
  const delay = directoryChanged ? Math.max(0, 1000 - (performance.now() - directoryLastRead)) : idleDelay;
  directoryTimer = setTimeout(refreshDirectory, delay);
}

async function refreshDirectory() {
  if (mode !== 'lobby' || pendingConnect || document.hidden || directoryScan) return;
  chipLeaderboard.refreshIfStale();
  clearTimeout(directoryTimer);
  const controller = new AbortController();
  directoryScan = controller;
  directoryChanged = false;
  directoryLastRead = performance.now();
  stopDirectoryEvents ??= subscribeDirectoryEvents(accountClient, {
    onChange:queueDirectoryChange,
    onStatus(connected) {
      if (directoryConnected === connected) return;
      directoryConnected = connected;
      queueDirectoryChange();
    }
  });
  let nextScan;
  if (!listedRooms.length) renderPublicTables(listedRooms, {loading:true});
  try {
    const rooms = await listPublicRooms({signal:controller.signal});
    if (controller.signal.aborted) return;
    listedRooms = rooms;
    nextScan = rooms.some(room => room.phase === 'settling') ? 8000 : 45000;
    renderPublicTables(rooms);
  } catch (error) {
    if (!controller.signal.aborted) {
      renderPublicTables(listedRooms, {error:error.message});
      nextScan = 15000;
    }
  } finally {
    if (directoryScan === controller) {
      directoryScan = null;
      scheduleDirectoryRead(directoryConnected ? nextScan : 5000);
    }
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { clearTimeout(activeTimer); pauseDirectory(); return; }
  if (mode === 'practice') { checkPracticeClock(); return; }
  if (mode === 'public') { publicLobby.wake(); chipReader?.wake(); return; }
  if (mode === 'spectate') { chipReader?.wake(); return; }
  if (mode === 'lobby' || settlingHand) refreshActiveHand();
  refreshDirectory();
});
$('public-refresh').onclick = () => { refreshActiveHand(); refreshDirectory(); };
$('public-tables').addEventListener('click', event => {
  const button = event.target.closest('[data-public-code][data-public-intent]');
  if (!button) return;
  const kind = button.hasAttribute('data-public-empty') ? 'create' : 'join';
  openForm(kind, button.dataset.publicCode, button.dataset.publicIntent, Number(button.dataset.publicSlot), true);
});

function pauseCountdownForDialog(dialog = $('modal')) {
  if (mode === 'public') {
    if (!snapshot?.isHost || snapshot.nextRound?.status !== 'running' || publicModalPause) return;
    const lobby = publicLobby, handId = snapshot.chipHandId;
    const paused = publicModalPause = publicAction('next',{wanted:false});
    dialog.addEventListener('close', async () => {
      const receipt = await paused;
      if (publicModalPause !== paused) return;
      publicModalPause = null;
      if (receipt && publicLobby === lobby && snapshot.isHost && snapshot.chipHandId === handId &&
          snapshot.nextRound?.status === 'paused') void publicAction('next',{wanted:true});
    },{once:true});
    return;
  }
  if (!authority || nextRound.state?.status !== 'running') return;
  nextRound.pause();
  const paused = nextRound.state;
  dialog.addEventListener('close', () => {
    if (nextRound.state === paused && resultKey() === paused.key) nextRound.resume();
  }, {once:true});
}

function modal(title, content) {
  dialogRevision++;
  $('modal-content').innerHTML = '<h2 id="modal-title">' + escape(title) + '</h2>' + content;
  if (!$('modal').open) $('modal').showModal();
  pauseCountdownForDialog();
}

function cancelRoomConnection() {
  const controller = pendingConnect;
  pendingConnect = null;
  controller?.abort();
}
function closeModal() {
  dialogRevision++;
  const connecting = pendingConnect && $('modal').open && $('setup-form');
  if (connecting) cancelRoomConnection();
  $('modal').close();
  if (connecting && !transport) {
    if (mode === 'joining') mode = 'lobby';
    if (mode === 'lobby') refreshDirectory();
  }
}
$('close-modal').onclick = closeModal;
$('modal').addEventListener('cancel', event => { event.preventDefault(); closeModal(); });
$('modal').addEventListener('click', event => { if (event.target === $('modal')) closeModal(); });
let restoreRoomLobby = false;
window.addEventListener('pagehide', event => {
  if (mode === 'lobby') pauseDirectory();
  if (mode === 'public') {
    // On reload the tab can prove the same membership again. The server
    // expires abandoned visitors and transfers the role independently.
    if (!event.persisted) publicLobby?.close();
    return;
  }
  if (mode === 'host' || mode === 'guest') {
    if (mode === 'host' && authority?.connections.size) backups?.share();
    const release = publicListing?.leavePage();
    if (release) trackDirectoryRelease(roomCode,release);
    publicListing = null;
    restoreRoomLobby = event.persisted;
    stopSession(null,{navigatingAway:true});
    return;
  }
  dialogRevision++;
  if (!pendingConnect || transport) return;
  if (mode === 'spectate') { cancelRoomConnection(); draw(); return; }
  if ($('modal').open && $('setup-form')) closeModal();
  else if (mode === 'joining') stopSession();
});
window.addEventListener('pageshow', event => {
  if (event.persisted && mode === 'lobby' && !restoreRoomLobby) {
    refreshDirectory(); refreshActiveHand(); return;
  }
  if (event.persisted && mode === 'practice') { checkPracticeClock(); return; }
  if (event.persisted && mode === 'public') { publicLobby.wake(); return; }
  if (!event.persisted || !restoreRoomLobby) return;
  restoreRoomLobby = false;
  showAfterRoomExit();
});
function activeRules() {
  if (!snapshot) return DEFAULT_RULES;
  // Rooms hosted by the earlier version always start the auction at 13.
  return snapshot.game?.rules ?? snapshot.rules ?? {...DEFAULT_RULES, minBid:13, doubleMisdeal:false};
}

function rulesSummary(rules) {
  return `<dl class="rules-summary">
    <div><dt>최저 공약</dt><dd data-rule-value="minBid">${escape(rules.minBid)}점</dd></div>
    <div><dt>초구 프렌드 가능</dt><dd data-rule-value="allowFirstFriend">${rules.allowFirstFriend ? '허용' : '미허용'}</dd></div>
    <div><dt>초구 조커콜 효력</dt><dd data-rule-value="allowFirstJokerCall">${rules.allowFirstJokerCall ? '효력 있음' : '효력 없음'}</dd></div>
    <div><dt>막구 조커 효력</dt><dd data-rule-value="allowLastJoker">${rules.allowLastJoker ? '효력 있음' : '효력 없음'}</dd><dd class="rule-detail">마지막 트릭 조커가 기루다를 이김</dd></div>
    <div><dt>딜미스 배수</dt><dd data-rule-value="doubleMisdeal">${rules.doubleMisdeal ? '켜짐' : '꺼짐'}</dd></div>
  </dl>`;
}

const tableRules = [
  ['minBid', '최저 공약', '경매에서 처음 부를 수 있는 점수'],
  ['allowFirstFriend', '초구 프렌드 가능', '첫 트릭의 승자를 프렌드로 지정'],
  ['allowFirstJokerCall', '초구 조커콜 효력', '첫 트릭부터 조커콜 선언'],
  ['allowLastJoker', '막구 조커 효력', '마지막 트릭 조커가 기루다를 이김'],
  ['doubleMisdeal', '딜미스 배수', '딜미스 선언마다 다음 정산이 2배가 됩니다. 전원 패스는 배수를 바꾸지 않습니다.']
];

function ruleEditor(rules, {room = false, editable = true} = {}) {
  const fields = tableRules.map(([key, title, detail]) => {
    const noteId = 'room-note-' + key;
    const attributes = `name="${key}" aria-label="${title}"${room ? ' aria-describedby="' + noteId + '"' : ''}`;
    let control;
    if (!editable) {
      const [off, on] = key === 'doubleMisdeal' ? ['꺼짐','켜짐'] : key === 'allowFirstFriend' ? ['미허용','허용'] : ['효력 없음','효력 있음'];
      const value = key === 'minBid' ? escape(rules[key]) + '점' : (rules[key] ? on : off);
      control = `<span class="room-rule-value" data-rule-value="${key}">${value}</span>`;
    } else if (key === 'minBid') {
      const options = Array.from({length:8}, (_, i) => i + 13).map(points =>
        `<option value="${points}"${points === rules[key] ? ' selected' : ''}>${points}점</option>`).join('');
      control = `<select ${attributes}>${options}</select>`;
    } else {
      control = `<input type="checkbox" role="switch" ${attributes}${rules[key] ? ' checked' : ''}>`;
    }
    if (!room) return `<label class="rule-row"><span><strong>${title}</strong><small>${detail}</small></span>${control}</label>`;
    return `<div class="room-rule-cell">
      <button type="button" class="room-rule-label" id="room-help-${key}" aria-describedby="${noteId}" aria-expanded="false">${title}</button>
      <small role="tooltip" class="room-rule-tip" id="${noteId}">${detail}</small>
      <div class="rule-row">${control}</div></div>`;
  }).join('');
  return `<fieldset class="rule-settings${room ? ' room-rule-settings' : ''}"><legend>테이블 규칙</legend>
    ${room ? '<div class="room-rule-grid">' + fields + '</div>' : fields}</fieldset>`;
}

function bindRoomRuleHints(settings) {
  const close = () => settings.querySelector('[aria-expanded="true"]')?.setAttribute('aria-expanded', 'false');
  settings.onclick = event => {
    const label = event.target.closest('.room-rule-label');
    const open = label?.getAttribute('aria-expanded') === 'false';
    close();
    if (open) {
      label.focus({preventScroll:true});
      label.setAttribute('aria-expanded', 'true');
    }
  };
  settings.onfocusout = close;
  settings.onkeydown = event => {
    if (event.key === 'Escape') {
      close();
      event.target.closest('.room-rule-cell')?.classList.add('hint-dismissed');
    }
  };
  settings.onfocusin = settings.onpointerover = event => event.target.closest('.room-rule-cell')?.classList.remove('hint-dismissed');
}

function readRules(container) {
  return {
    minBid: Number(container.querySelector('[name="minBid"]').value),
    allowFirstFriend: container.querySelector('[name="allowFirstFriend"]').checked,
    allowFirstJokerCall: container.querySelector('[name="allowFirstJokerCall"]').checked,
    allowLastJoker: container.querySelector('[name="allowLastJoker"]').checked,
    doubleMisdeal: container.querySelector('[name="doubleMisdeal"]').checked
  };
}

function seriesPicker(limit = null) {
  const options = [10, 20, null].map(value =>
    `<label><input type="radio" name="roundLimit" value="${value ?? 0}"${value === limit ? ' checked' : ''}><span>${value ? value + '판' : '무제한'}</span></label>`);
  return `<fieldset class="series-picker"><legend>경기 판수</legend><div>${options.join('')}</div></fieldset>`;
}

function selectedLimit(container) {
  return Number(container.querySelector('[name="roundLimit"]:checked')?.value) || null;
}

const paceLabels = {slow:'느리게', normal:'보통', fast:'빠르게'};

function paceSetting(pace) {
  const selected = normalizeGameSpeed(pace);
  const choices = Object.entries(paceLabels).map(([value, label]) =>
    `<label><input type="radio" name="pace" value="${value}"${value === selected ? ' checked' : ''}><span>${label}</span></label>`);
  return '<fieldset class="series-picker pace-picker"><legend>진행 속도</legend><div>' + choices.join('') + '</div></fieldset>';
}

function roomGameOptions(snapshot, host) {
  const board = snapshot.scoreboard;
  const limit = board?.roundLimit ?? 0;
  const selectedPace = normalizeGameSpeed(snapshot.pace);
  const picker = (name, title, values, selected) => {
    const options = values.map(([value, label]) =>
      `<option value="${value}"${value === selected ? ' selected' : ''}>${label}</option>`).join('');
    return `<label class="room-game-option"><strong>${title}</strong><select name="${name}">${options}</select></label>`;
  };
  const series = host && !board?.rounds ? picker('roundLimit', '경기 판수', [[10,'10판'],[20,'20판'],[0,'무제한']], limit) : seriesSummary(board);
  const speed = host ? picker('pace', '진행 속도', Object.entries(paceLabels), selectedPace)
    : `<p class="series-summary"><strong>진행 속도</strong> ${paceLabels[selectedPace]}</p>`;
  return '<div class="room-game-options">' + series + speed + roomModelOption(snapshot, host) + '</div>';
}

function seriesSummary(board) {
  const limit = board?.roundLimit;
  let target = '판수 미확인';
  if (limit === null) target = '무제한' + (board.rounds > 0 ? ' · ' + board.rounds + '판 완료' : '');
  else if (limit === 10 || limit === 20) {
    target = limit + '판';
    if (Number.isSafeInteger(board.rounds)) target += ' · ' + Math.max(0, limit - board.rounds) + '판 남음';
  }
  return `<p class="series-summary"><strong>경기 판수</strong> ${target}</p>`;
}

function showRules() {
  const rules = activeRules();
  const board = snapshot?.scoreboard;
  const remote = chipReader?.handId === snapshot?.chipHandId ? chipReader?.current?.game : null;
  const scoringVersion = snapshot ? displayedScoringVersion(remote ?? snapshot.game, board, Boolean(snapshot.chipHandId)) : undefined;
  modal('게임 규칙', '<div class="rules-wrap">' + rulesSummary(rules) + modelSummary(snapshot) + rulesContent(rules, scoringVersion) + '</div>');
}
$('nav-rules').onclick = showRules;

function stopSession(message, {returnToObserver = false, navigatingAway = false} = {}) {
  generation++;
  if (publicLobby) { try { sessionStorage.removeItem('mighty-public-visit'); } catch {} }
  publicLobby?.close(); publicLobby = publicOffer = publicModalPause = null;
  dialogRevision++;
  cancelRoomConnection();
  reconnecting?.abort(); reconnecting = null;
  clearTimeout(restoreTimer);
  missingPeers.clear();
  backups?.close(); backups = null;
  backupTicket = memberKey = inheritedHand = null;
  pausedAfterTransfer = null;
  publicReader?.close(); publicReader = null;
  clearTimeout(departureTimer);
  departureHand = null;
  nextRound.sync(null);
  preparing?.consent.close();
  preparing = acceptedOffer = null;
  $('room').inert = $('game').inert = false;
  chipReader?.close();
  chipReader = null;
  paceRequest = null;
  roomAccounts.clear();
  if (publicListing) trackDirectoryRelease(roomCode,publicListing.close());
  publicListing = null;
  clearTimeout(practiceTurnTimer);
  botDueAt = null;
  botWorker?.terminate();
  botWorker = null;
  settingAnalysis?.worker?.terminate();
  settingAnalysis = null;
  workerUnavailable = false;
  const oldTransport = transport;
  transport = null;
  oldTransport?.close();
  authority = snapshot = null;
  roomCode = '';
  watchOnlyRoom = null;
  mode = returnToObserver ? 'joining' : 'lobby';
  resetRoomChat();
  if ($('modal').open) closeModal();
  $('room').replaceChildren();
  clearGame($('game'));
  if (!navigatingAway) showAfterRoomExit(message, returnToObserver);
}

function showAfterRoomExit(message, returnToObserver = false) {
  const url = new URL(location.href);
  if (url.searchParams.has('room')) {
    url.searchParams.delete('room');
    history.replaceState(null,'',url);
  }
  if (returnToObserver) {
    showScreen('room');
    $('room').innerHTML = '<section class="room-panel"><h2>관전석에 다시 연결 중</h2><p role="status">새 방장이 테이블을 여는 중입니다.</p><button id="cancel-observer-return" class="plain-button" type="button">연결 취소하고 로비로</button></section>';
    $('cancel-observer-return').onclick = () => stopSession();
    $('cancel-observer-return').focus();
    return;
  }
  showScreen('lobby');
  // The last scan predates the entire visit. In particular our former host
  // may just have closed; only show tables confirmed by a fresh scan.
  listedRooms = [];
  renderPublicTables(listedRooms, {loading:true});
  refreshDirectory();
  refreshActiveHand();
  window.scrollTo(0,0);
  if (message) toast(message);
}

async function handOverToAI(handId, finishIfAlone) {
  const data = await chipRequest({op:'leave', handId, ...(finishIfAlone ? {finishIfAlone:true} : {})});
  if (data.handId !== handId || !data.game || (!data.game.result && data.seat !== -1)) {
    throw new Error('서버에서 퇴장을 확인하지 못했습니다. 다시 시도해 주세요.');
  }
  return data;
}

function rememberDeparture(data, finishIfAlone) {
  activeRead = null;
  if (data.game.result) {
    settlingHand = null;
    setActiveHand(null);
    accountClient.refreshWallet().catch(error => toast(error.message));
  } else {
    setActiveHand(data.handId);
    const allBots = finishIfAlone && data.bots?.length === 5 && data.bots.every(Boolean);
    settlingHand = {handId:data.handId, allBots, delay:allBots ? 1200 : 12000};
  }
  scheduleActiveLookup();
}

function confirmPreviousHandLeave(handId, inRoom = false) {
  const userId = accountClient.state.user?.id, token = generation;
  modal('이전 칩 대국을 AI에게 맡길까요?', '<p>AI가 남은 패를 대신 치고, 이 판의 칩은 내 계정에 정산됩니다. 다른 플레이어가 남아 있으면 그 판이 끝난 뒤 새 칩 대국을 시작할 수 있습니다.' +
    (inRoom ? ' 지금 있는 방은 그대로 유지됩니다.' : '') +
    '</p><p class="form-error" role="alert" id="hand-leave-error"></p><div class="room-actions"><button class="plain-button" id="keep-hand">취소</button><button class="primary-button" id="confirm-hand-leave">이전 판을 AI에게 맡기기</button></div>');
  $('keep-hand').onclick = closeModal;
  $('confirm-hand-leave').onclick = async event => {
    const button = event.currentTarget;
    if (!$('modal').open || !button.isConnected || token !== generation || accountClient.state.user?.id !== userId) return;
    if (resumeHand !== handId) {
      closeModal(); toast('이전 판이 이미 종료되었습니다.'); return;
    }
    button.disabled = true;
    $('hand-leave-error').textContent = '';
    try {
      const data = await handOverToAI(handId, true);
      if (generation !== token || accountClient.state.user?.id !== userId) return;
      rememberDeparture(data, true);
      if (button.isConnected && $('modal').open) closeModal();
      toast(data.game.result ? '이전 판의 칩 정산이 끝났습니다.' : 'AI가 이전 판을 마저 진행합니다. 정산이 끝나면 새 판에 참가할 수 있습니다.');
    } catch (error) {
      if (button.isConnected && $('modal').open && accountClient.state.user?.id === userId) $('hand-leave-error').textContent = error.message;
    } finally { button.disabled = false; }
  };
}

function handleChipError(error) {
  if (error.code !== 'active_hand') { toast(error.message); return; }
  const token = generation, userId = accountClient.state.user?.id;
  lookupActiveHand().then(handId => {
    if (token !== generation || accountClient.state.user?.id !== userId) return;
    if (handId) confirmPreviousHandLeave(handId, true);
    else toast('이전 판이 정산되었습니다. 다시 시작해 주세요.');
  }).catch(error => { if (token === generation) toast(error.message); });
}

function currentHandKey() {
  return snapshot?.chipHandId ?? (mode === 'practice' && snapshot?.game ? 'practice' : null);
}

async function leaveTable(message, settlement = null) {
  const token = generation;
  if (mode === 'public') {
    await publicLobby.send('leave');
    if (settlement && token === generation) {
      activeRead = null;
      setActiveHand(settlement.handId);
      settlingHand = {...settlement,delay:1200};
    }
  }
  if (mode === 'host' && backups?.size) {
    backups.share();
    publicListing?.stop(); publicListing = null;
    await backups.giveToNext();
  }
  if (token === generation) stopSession(message);
}
function systemNotice(message){
  if($('modal').open)closeModal();
  modal('접속 안내','<p id="system-notice-text"></p><button class="primary-button" id="system-notice-ok">확인</button>');
  $('system-notice-text').textContent=message;
  $('system-notice-ok').onclick=closeModal;
}
async function autoLeaveTable(message) {
  const token=generation;
  if(!onlineTable() || leavingGeneration===token)return;
  leavingGeneration=token;
  const handId=snapshot?.chipHandId, current=chipReader?.current;
  const playing=handId && !current?.game.result && snapshot?.game && !snapshot.game.result &&
    mode!=='spectate' && (!snapshot.spectator || resumeHand===handId);
  const noObservers=(snapshot?.spectators?.length??0)<=(snapshot?.spectator?1:0);
  const settlement=playing ? {handId,allBots:Boolean(noObservers && current?.bots?.every((b,i)=>b||i===snapshot.seat))} : null;
  try {
    if(playing && mode!=='public'){
      const data=await handOverToAI(handId,noObservers);
      if(token!==generation)return;
      rememberDeparture(data,noObservers);
    }
    if(token!==generation)return;
    await leaveTable(undefined,settlement);
    if(generation===token+1 && mode==='lobby')systemNotice(message);
  } catch(error) {
    if(token===generation){stopSession();systemNotice(message+' '+(error.status===410?'': '연결이 끊겨 서버에서 자리 정리를 마칠 때까지 잠시 걸릴 수 있습니다.'));}
  } finally {if(leavingGeneration===token)leavingGeneration=null;}
}
function finishReservedDeparture() {
  const message = mode === 'practice' ? '이번 연습 판을 마치고 로비로 돌아왔습니다.' :
    '이번 판의 칩 정산을 마치고 방에서 나왔습니다.';
  if (leavingGeneration === generation) return;
  leavingGeneration = generation;
  void leaveTable(message).catch(error => toast(error.message)).finally(() => { leavingGeneration = null; });
}

function requestLeave() {
  if (mode === 'spectate' && pendingConnect) { cancelRoomConnection(); draw(); }
  if (mode === 'joining' && pendingConnect && !transport) { stopSession(); return; }
  if (mode === 'lobby' || preparing || leavingGeneration === generation) return;
  const canWatch = (mode === 'host' || mode === 'public') && snapshot.publicRoom && !snapshot.spectator &&
    snapshot.game && snapshot.game.phase !== 'result';
  const handId = snapshot?.chipHandId, token = generation;
  const handKey = currentHandKey();
  const canReserve = handKey && !snapshot.spectator && snapshot.game?.phase !== 'result' &&
    !chipReader?.current?.game.result;
  const playing = handId && snapshot.game?.phase !== 'result';
  const leavingOwnHand = mode !== 'spectate' && playing && (!snapshot.spectator || resumeHand === snapshot.chipHandId);
  let reason = '이 방에서 나갑니다.';
  if (mode === 'host') {
    reason = backups?.size ? '남아 있는 참가자가 방장을 이어받습니다.' : '테이블에서 나와 로비로 돌아갑니다.';
  } else if (mode === 'practice') reason = '현재 연습 게임이 종료됩니다.';
  else if (mode === 'spectate') reason = '관전을 끝내고 로비로 돌아갑니다.';
  else if (snapshot?.spectator) reason = '관전을 끝냅니다. 신청한 자리 예약도 취소됩니다.';
  if (playing && !snapshot.spectator) reason += ' AI가 내 패를 마저 치고, 이 판의 칩은 내 계정에 정산됩니다.';
  const stepAside = canWatch ? '<button class="primary-button" id="host-watch">AI에게 맡기고 관전</button>' : '';
  const schedule = canReserve ? '<button class="plain-button" id="reserve-departure">' +
    (departureHand ? '나가기 예약 취소' : '나가기 예약') + '</button>' : '';
  const scheduleHint = !canReserve ? '' : departureHand ? '<p>이번 판이 끝나면 자동으로 나가도록 예약했습니다.</p>' :
    '<p>나가기 예약을 선택하면 이번 판을 직접 마치고 ' +
    (mode === 'practice' ? '로비로 돌아갑니다.' : '칩 정산 후 방에서 나갑니다.') + '</p>';
  modal('로비로 나갈까요?', '<p>' + reason +
    '</p>' + scheduleHint + '<p class="form-error" role="alert" id="quit-error"></p><div class="room-actions"><button class="plain-button" id="stay">계속하기</button>' + schedule + stepAside +
    '<button class="' + (canWatch ? 'plain-button' : 'primary-button') + '" id="quit">나가기</button></div>');
  $('stay').onclick = closeModal;
  const buttons = $('quit').parentElement.querySelectorAll('button');
  const errorLine = $('quit-error');
  if (canReserve) $('reserve-departure').onclick = async () => {
    if (generation !== token || currentHandKey() !== handKey || !errorLine.isConnected) return;
    const wanted = !departureHand;
    if (snapshot.game?.result || chipReader?.current?.game.result) {
      if (wanted) finishReservedDeparture();
      else { closeModal(); toast('이미 이번 판의 정산이 끝났습니다.'); }
      return;
    }
    if (mode === 'public') {
      try {
        await publicLobby.send('depart',{wanted,handId});
        if (generation !== token) return;
        closeModal(); toast(wanted ? '이번 판이 끝나면 방에서 나갑니다.' : '나가기 예약을 취소했습니다.');
      } catch (error) { errorLine.textContent = error.message; }
      return;
    }
    if (mode === 'guest' && snapshot.supportsReservedExit &&
        !transport?.send({type:'reserve-departure',handId,wanted})) {
      errorLine.textContent = '방장과의 연결을 확인해 주세요.';
      return;
    }
    // A cancellation racing with settlement is only valid if the host still
    // had the seat. Older hosts rely on this guest declining the next offer.
    const waitForCancel = !wanted && mode === 'guest' && snapshot.supportsReservedExit;
    if (!waitForCancel) departureHand = wanted ? handKey : null;
    closeModal();
    draw();
    toast(wanted ? '나가기를 예약했습니다. 이번 판은 계속 플레이하세요.' :
      waitForCancel ? '나가기 예약 취소를 요청했습니다.' : '나가기 예약을 취소했습니다.');
  };
  async function leave(watch) {
    if (generation !== token || leavingGeneration === token || !$('modal').open || !errorLine.isConnected) return;
    leavingGeneration = token;
    buttons.forEach(button => { button.disabled = true; });
    errorLine.textContent = '';
    try {
      if (mode === 'public') {
        // The server commits the seat change and its AI substitution together.
        if (watch) {
          await publicLobby.send('watch');
          if (generation === token) closeModal();
        } else {
          const alone = (snapshot.spectators?.length ?? 0) <= (snapshot.spectator ? 1 : 0) &&
            chipReader?.current?.bots.every((bot,seat) => bot || seat === snapshot.seat);
          await leaveTable(null,leavingOwnHand ? {handId,allBots:Boolean(alone)} : null);
        }
        return;
      }
      if (leavingOwnHand) {
        const otherSpectators = (snapshot.spectators?.length ?? 0) > (snapshot.spectator ? 1 : 0);
        const finishIfAlone = !watch && !otherSpectators;
        const data = await handOverToAI(handId, finishIfAlone);
        if (generation !== token) return;
        if (!watch) rememberDeparture(data, finishIfAlone);
      }
      if (watch) {
        authority.leaveHostSeat(); departureHand = null; closeModal(); clearGame($('game')); publish();
      } else await leaveTable();
    } catch (error) {
      if (generation !== token) return;
      if ($('modal').open && errorLine.isConnected) errorLine.textContent = error.message;
      else toast(error.message);
    } finally {
      if (leavingGeneration === token) leavingGeneration = null;
      buttons.forEach(button => { button.disabled = false; });
    }
  }
  $('quit').onclick = () => leave(false);
  if (canWatch) $('host-watch').onclick = () => leave(true);
}
$('nav-lobby').onclick = requestLeave;
document.querySelector('.brand').addEventListener('click', event => {
  event.preventDefault();
  if (mode !== 'lobby') requestLeave();
});

function roomLink() {
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('room',roomCode);
  return url.href;
}
async function copyInvite() {
  try { await navigator.clipboard.writeText(roomLink()); toast('초대 링크를 복사했어요. 친구에게 보내 주세요.'); }
  catch {
    modal('초대 링크','<p>링크를 복사해서 친구에게 보내 주세요.</p><label class="field">초대 주소<input readonly id="invite-url"></label>');
    $('invite-url').value = roomLink();
    $('invite-url').select();
  }
}
function applySeatChoice(session, id, choice) {
  switch (choice.kind) {
    case 'move': return session.moveSeat(id, choice.target, choice.revision);
    case 'request': return session.requestSeatSwap(id, choice.target, choice.revision);
    case 'accept': return session.answerSeatSwap(id, true, choice.revision);
    case 'decline': return session.answerSeatSwap(id, false, choice.revision);
    case 'cancel': return session.cancelSeatSwap(id, choice.revision);
    default: throw new Error('자리 선택을 다시 확인해 주세요.');
  }
}
function sendSeatChoice(kind, target) {
  if (!snapshot || snapshot.game || !Number.isInteger(snapshot.hostSeat)) return;
  const choice = {type:'seat-choice', kind, revision:snapshot.revision};
  if (target !== undefined) choice.target = target;
  if (mode === 'public') {
    const revision = snapshot.revision;
    if (kind === 'accept' || kind === 'decline') publicAction('swap-answer',{accepted:kind === 'accept',revision});
    else if (kind === 'cancel') publicAction('swap-cancel',{revision});
    else publicAction(kind === 'request' ? 'swap' : 'seat',{target,revision});
    return;
  }
  if (mode === 'host') {
    try { if (applySeatChoice(authority, null, choice)) publish(); }
    catch (error) { toast(error.message); }
  } else if (mode === 'guest' && !transport?.send(choice)) {
    toast('방장과의 연결을 확인해 주세요.');
  }
}
function requestSeat(target) {
  if (snapshot.spectator) changeReservation(true, target);
  else sendSeatChoice(snapshot.players[target] ? 'request' : 'move', target);
}
function answerSwap(accept) {
  sendSeatChoice(accept ? 'accept' : 'decline');
}
function cancelSwap() {
  sendSeatChoice('cancel');
}
function drawRoom() {
  const host = mode === 'host' || (mode === 'public' && snapshot.isHost);
  const waitingPlayers = snapshot.players.map(p => p?.bot ? null : p);
  const occupied = waitingPlayers.filter(Boolean).length;
  const room = $('room');
  const canWatch = snapshot.publicRoom && !snapshot.spectator;
  const focus = room.contains(document.activeElement) ? document.activeElement : null;
  const focusSeat = focus?.closest('[data-room-seat]')?.dataset.roomSeat;
  const canChoose = Number.isInteger(snapshot.hostSeat) && (!snapshot.spectator || snapshot.supportsOpenSeatChoice);
  const hostSeat = snapshot.hostSeat ?? 0;
  const swap = snapshot.swap;
  const seats = waitingPlayers.map((player, index) => {
    const mine = index === snapshot.seat;
    const isHostSeat = index === hostSeat;
    const roles = [isHostSeat && '방장', mine && '나'].filter(Boolean).join(' · ');
    const number = (index + 1) + '번 자리';
    const canMove = canChoose && !mine && (!player || (!snapshot.spectator && !swap));
    const contents = `<span class="seat-caption"><span class="seat-number">${number}</span>
      ${roles ? '<span class="seat-tag">' + roles + '</span>' : ''}</span>
      <span class="seat-identity"><strong class="seat-name"${player ? ' title="' + escape(player.name) + '"' : ''}>${player ? escape(player.name) : '빈자리'}</strong></span>
      ${canMove ? '<span class="seat-action">' + (player ? '교환 요청' : '여기 앉기') + '</span>' : ''}`;
    const description = player ? number + ' ' + player.name + (isHostSeat ? ' 방장' : '') + '에게 자리 교환 요청' : number + '에 앉기';
    return `<li data-room-seat="${index}" class="${mine ? 'seat-mine' : player ? 'seat-occupied' : 'seat-open'}"${mine ? ' aria-current="true" tabindex="-1"' : ''}>
      ${canMove ? '<button type="button" class="seat-place" data-choose-seat="' + index + '" aria-label="' + escape(description) + '">' + contents + '</button>'
        : '<div class="seat-place">' + contents + '</div>'}</li>`;
  }).join('');
  let swapPanel = '';
  if (swap) {
    const incoming = swap.to === snapshot.seat;
    const other = incoming ? swap.from : swap.to;
    const who = (other + 1) + '번 ' + escape(snapshot.players[other].name) + '님';
    const message = incoming ? who + '이 자리 교환을 요청했습니다.' : who + '에게 자리 교환을 요청했습니다.';
    const actions = incoming
      ? '<button type="button" class="primary-button" id="swap-accept">수락</button><button type="button" class="plain-button" id="swap-decline">거절</button>'
      : '<button type="button" class="plain-button" id="swap-cancel">요청 취소</button>';
    swapPanel = '<div id="seat-swap"><p role="status">' + message + '</p><div class="swap-actions">' + actions + '</div></div>';
  }
  let roomPanel = room.querySelector('.room-panel');
  if (!roomPanel) {
    roomPanel = document.createElement('section');
    roomPanel.className = 'room-panel';
    room.append(roomPanel);
  }
  const startHint = snapshot.preparing ? '참가자 계정과 칩 잔액을 확인하고 있습니다.' : host
    ? (!occupied ? '한 명 이상 자리에 앉으면 게임을 시작할 수 있습니다.' : occupied === 5 ? '다섯 자리가 모두 찼습니다.' : '')
    : snapshot.spectator ? '방장이 게임을 시작하면 보드에서 관전할 수 있습니다.' : '방장이 게임을 시작하면 카드를 받습니다.';
  const startSection = '<div class="room-start"><div class="room-start-actions">' + (host
    ? '<button type="button" id="start-round" class="round-start-button"' + (startHint ? ' aria-describedby="room-start-hint"' : '') + (!occupied || snapshot.preparing ? ' disabled' : '') + '>' +
      (snapshot.preparing ? '참가자 확인 중…' : '게임 시작') + '</button>'
    : '') + (canWatch ? '<button type="button" class="plain-button" id="lobby-watch">관전석으로</button>' : '') +
    '<button type="button" class="plain-button" id="room-leave">나가기</button></div>' + (startHint ? '<p id="room-start-hint">' + startHint + '</p>' : '') + '</div>';
  roomPanel.innerHTML = '<h1>' + (snapshot.publicRoom ? '공개 게임 대기실' : '게임 대기실') + '</h1>' +
    (snapshot.publicRoom ? '' : '<p>친구에게 방 코드나 초대 링크를 보내 주세요.</p>') +
    '<div class="room-code-section"><span>방 코드</span><strong class="room-code">' + escape(roomCode) + '</strong><button id="copy-invite" class="plain-button">초대 링크 복사</button></div>' +
    '<div class="seat-heading"><h2>' + (canChoose ? '자리 선택' : '참가자') + '</h2><span>참가 ' + occupied + ' / 5</span></div>' +
    (canChoose && snapshot.spectator && occupied === 5 ? '<p class="seat-hint">다섯 자리가 모두 찼습니다. 아래에서 다음 자리를 예약할 수 있습니다.</p>' : '') +
    '<ol class="seat-list ' + (canChoose ? 'seat-map' : 'seat-readonly') + '" aria-label="자리 번호 순서">' + seats + '</ol>' + swapPanel +
    startSection + roomGameOptions(snapshot, host) +
    ruleEditor(activeRules(), {room:true, editable:host}) +
    '<section class="public-audience" hidden></section>';
  $('copy-invite').onclick = copyInvite;
  $('room-leave').onclick = requestLeave;
  if (canWatch) $('lobby-watch').onclick = () => {
    if (mode === 'public') publicAction('watch');
    else if (host) {
      if (!preparing && !authority.round && authority.sitOut(null)) publish();
    } else if (!transport?.send({type:'lobby-watch',revision:snapshot.revision})) toast('방장과의 연결을 확인해 주세요.');
  };
  room.querySelectorAll('[data-choose-seat]').forEach(button => {
    button.onclick = () => requestSeat(Number(button.dataset.chooseSeat));
  });
  if ($('swap-accept')) {
    $('swap-accept').onclick = () => answerSwap(true);
    $('swap-decline').onclick = () => answerSwap(false);
  }
  if ($('swap-cancel')) $('swap-cancel').onclick = cancelSwap;
  bindRoomRuleHints(room.querySelector('.room-rule-settings'));
  if (host) {
    $('start-round').onclick = startRound;
    const series = room.querySelector('select[name="roundLimit"]');
    if (series) {
      series.onchange = () => {
        const roundLimit = Number(series.value) || null;
        if (mode === 'public') return savePublicSetting('roundLimit',roundLimit);
        authority.setRoundLimit(roundLimit);
        rememberRoom({roundLimit});
        publish();
      };
      if (focus?.name === 'roundLimit') series.focus({preventScroll:true});
    }
    const pacePicker = room.querySelector('select[name="pace"]');
    pacePicker.onchange = event => {
      if (mode === 'public') return savePublicSetting('pace',event.target.value);
      authority.setPace(event.target.value);
      rememberRoom({pace:authority.pace});
      publish();
    };
    if (focus?.name === 'pace') pacePicker.focus({preventScroll:true});
    const modelPicker = room.querySelector('[name="modelChoice"]');
    if (modelPicker) modelPicker.onchange = event => {
      const modelChoice = event.target.value;
      if (mode === 'public') return savePublicSetting('modelChoice',modelChoice);
      authority.setModelChoice(modelChoice);
      rememberRoom({modelChoice});
      publish();
    };
    const settings = $('room').querySelector('.rule-settings');
    settings.onchange = () => {
      if (mode === 'public') return savePublicSetting('rules',readRules(settings));
      authority.setRules(readRules(settings));
      rememberRoom({rules:authority.rules});
      publish();
    };
    if (focus?.name) settings.elements.namedItem(focus.name)?.focus({preventScroll:true});
  }
  chat.attach(null, roomPanel);
  drawAudience();
  const oldControl = focus?.id ? $(focus.id) : null;
  if (focusSeat != null || focus?.id.startsWith('swap-')) {
    const button = focusSeat == null ? null : room.querySelector('[data-choose-seat="' + focusSeat + '"]');
    const next = oldControl || button || $('swap-cancel') || room.querySelector('.seat-mine');
    next?.focus({preventScroll:true});
  } else oldControl?.focus({preventScroll:true});
  if ($('modal').open && $('modal-content').querySelector('.rules-wrap')) showRules();
}

function drawAudience() {
  if (!snapshot) return;
  const node = $(snapshot.game ? 'game' : 'room').querySelector('.public-audience');
  if (mode === 'resume' || mode === 'spectate') { if (node) node.hidden = true; return; }
  if (node) renderPublicAudience(node, snapshot, {
    onReserve:() => changeReservation(true), onCancel:() => changeReservation(false)
  });
}

async function reconnectSpectatorLobby() {
  const watched = watchOnlyRoom;
  if (mode !== 'spectate' || !watched || pendingConnect) return;
  const controller = new AbortController();
  pendingConnect = controller;
  draw();
  try {
    await connectPublicWithDeadline(controller, async () => {
      const {signal} = controller;
      const rooms = await listPublicRooms({signal});
      signal.throwIfAborted();
      const room = rooms.find(entry => entry.slot === watched.slot && entry.code === watched.code);
      if (!room || !['waiting','playing','finished'].includes(room.phase)) {
        throw new Error('지금은 대기실이 닫혀 있습니다.');
      }
      const name = accountClient.state.user ? tableName(accountClient.state.user.nickname) : nickname;
      if (room.serverLobby === true) { await enterServerLobby(name,room,signal,{watchOnly:true}); return; }
      await connectRoom('join', name, watched.code, signal,
        {publicRoom:true, slot:watched.slot, intent:'watch', signalRoute:room.signalRoute});
    });
  } catch (error) {
    if (pendingConnect === controller && watchOnlyRoom === watched) {
      mode = 'spectate';
      if (chipReader?.current) snapshot = serverOnlySnapshot(chipReader.current);
      toast(error.message || '대기실에 연결하지 못했습니다.');
    }
  } finally {
    if (pendingConnect === controller) pendingConnect = null;
    if (mode === 'spectate' && watchOnlyRoom === watched) draw();
  }
}

async function changeReservation(wanted, seat) {
  if (!snapshot?.spectator) return;
  const token = generation;
  const choice = seat === undefined ? null : {type:'take-seat',target:seat,revision:snapshot.revision};
  if (wanted && !await mayPlay()) return;
  if (token !== generation || !snapshot?.spectator) return;
  if (mode === 'public') {
    if (choice) await publicAction('seat',{target:seat,revision:snapshot.revision});
    else await publicAction('reserve',{wanted});
  } else if (mode === 'host') {
    if (preparing) { toast('배패를 준비하고 있습니다. 잠시 후 다시 시도해 주세요.'); return; }
    try { applyReservation(authority, null, wanted, roomAccounts.get(null), choice); }
    catch (error) { toast(error.message); }
  } else {
    const packet = choice ?? {type:'reservation',wanted};
    if (!transport?.send({...packet,accountId:accountClient.state.user?.id})) toast('방장과의 연결을 확인해 주세요.');
  }
}

function applyReservation(session, id, wanted, accountId, choice = null) {
  const revision = session.revision;
  if (wanted) {
    if (!accountIdValid(accountId)) throw new Error('먼저 인증된 계정으로 로그인해 주세요.');
    if ((id === null ? session.hostSeat : session.seatFor(id)) >= 0 ||
        (roomAccounts.get(id) && roomAccounts.get(id) !== accountId)) throw new Error('참가 계정과 자리를 다시 확인해 주세요.');
    if ([...roomAccounts].some(([peer,actor]) => peer !== id && actor === accountId && session.hasSeatOrReservation(peer))) {
      throw new Error('이 계정은 이미 착석했거나 자리를 예약했습니다.');
    }
  }
  let changed;
  if (choice?.autoSeat === true) changed = session.takeAvailableSeat(id);
  else if (choice) changed = session.takeOpenSeat(id, choice.target, choice.revision);
  else changed = session.setReservation(id, wanted);
  if (!changed) return;
  if (wanted) {
    roomAccounts.set(id,accountId);
    if (id?.length === 64) backups.include(id,accountId);
  }
  if (revision === session.revision) publishAudience();
  else publish();
}

function draw() {
  if (!snapshot) return;
  if (!snapshot.game) { clearGame($('game')); showScreen('room'); drawRoom(); return; }
  showScreen('game');
  const remote = chipReader?.handId === snapshot.chipHandId ? chipReader?.current : null;
  const practice = mode === 'practice' ? snapshot : null;
  const reviewSession = practice?.game.result && authority?.hasCompletedPracticeReplay ? authority : null;
  const serverOnly = mode === 'resume' || mode === 'spectate';
  const useRoomSettings = remote?.game.result && !serverOnly;
  const host = Boolean(authority) || (mode === 'public' && snapshot.isHost);
  const mayChange = !snapshot.scoreboard?.complete && (mode === 'practice' || (host && remote) ||
    (mode === 'resume' && remote?.publicGame && !remote.game.result));
  renderGame($('game'),remote?.game ?? snapshot.game,{
    playbackHandId:remote?.handId ?? snapshot.chipHandId, recentTricks:remote?.recentTricks,
    names:remote?.names ?? snapshot.players.map(p => p?.name), isHost:host, scoreboard:snapshot.scoreboard,
    series:remote?.series ?? snapshot.series ?? seriesFromBoard(snapshot.scoreboard, Boolean(snapshot.game.result)),
    seatBalances:mode === 'practice' ? practiceSeatBalances(accountClient.state) : remote?.seatBalances,
    scoreDelta:remote?.myDelta, chipDelta:remote?.myChipDelta ?? remote?.myDelta, handDeltas:remote?.deltas, settlementSeat:remote?.mySettlementSeat, resumed:serverOnly,
    onConnectLobby:mode === 'spectate' && watchOnlyRoom ? reconnectSpectatorLobby : undefined,
    connectingLobby:Boolean(pendingConnect),
    turnDeadline:remote ? chipReader.localTurnDeadline : practice?.turnDeadline,
    thinkingDeadline:remote ? chipReader.localThinkingDeadline : practice?.thinkingDeadline,
    misdealRevealUntil:remote ? chipReader.localMisdealRevealUntil : undefined,
    seatTimeBanks:remote?.seatTimeBanks ?? practice?.seatTimeBanks,
    pace:useRoomSettings ? snapshot.pace : remote?.pace ?? snapshot.pace,
    pendingPace:pendingPace(chipReader),
    onPaceChange:mayChange ? changeTablePace : undefined,
    modelLabels:remote ? remote.models.map((id,i) => remote.bots[i] ? modelLabel(id) : '') :
      snapshot.players.map(p => p?.bot && p.modelId ? modelLabel(p.modelId) : ''),
    replaySetupLabel: mode === 'practice' ? (snapshot.scoreboard?.complete ? '새 연습 경기 설정' : '규칙·AI 바꿔서 시작') : '대기실로 돌아가기',
    getPracticeReview:reviewSession ? () => reviewSession.completedPracticeReplay() : undefined,
    onPracticeReviewOpen:reviewSession ? pauseCountdownForDialog : undefined,
    nextRound:authority ? nextRound.state : snapshot.nextRound, departing:Boolean(departureHand),
    onResultShown() {
      if (departureHand && departureHand === currentHandKey()) {
        const hand = departureHand, token = generation;
        clearTimeout(departureTimer);
        departureTimer = setTimeout(() => {
          if (token === generation && hand === departureHand) finishReservedDeparture();
        }, 4000);
        return;
      }
      const key = resultKey();
      if (key) {
        nextRound.sync(key);
        if (pausedAfterTransfer === key) { pausedAfterTransfer=null; nextRound.pause(); }
        if ($('modal').open) pauseCountdownForDialog();
      }
    },
    onToggleNextRound() {
      if (mode === 'public') { publicAction('next',{wanted:snapshot.nextRound?.status === 'paused'}); return; }
      if (!resultKey()) return;
      if (nextRound.state?.status === 'paused') nextRound.resume();
      else nextRound.pause();
    },
    onRules:showRules, onLeave:requestLeave, onReplay() {
      if (mode === 'public') { startRound(); return; }
      const key = resultKey();
      if (!key) return;
      nextRound.sync(key);
      nextRound.startNow();
    },
    onReplaySetup() {
      if (mode === 'public') { publicAction('lobby'); return; }
      if (departureHand || authority?.round?.phase !== 'result') return;
      if (mode === 'practice') openPracticeSetup();
      else if (mode === 'host') { authority.returnToRoom(); publish(); }
      window.scrollTo(0,0);
    },
    onAction(action) {
      if (snapshot.spectator) return false;
      if (snapshot.chipHandId) {
        if (!remote || remote.seat < 0) return false;
        const hand = chipReader;
        const receipt = hand.act(action).then(accepted => {
          if (hand !== chipReader) return false;
          if (mode === 'guest' && (action.type !== 'play' || accepted)) {
            transport?.send({type:'chip-wake',handId:hand.handId,revision:hand.current?.revision});
          }
          return accepted;
        }).catch(error => {
          if (hand === chipReader) toast(error.message);
          return false;
        });
        if (action.type === 'play' || action.type === 'prepare' || action.type === 'claim' || remote.game.choices.misdeal) return receipt;
        void receipt.then(() => { if (hand === chipReader) draw(); });
        return true;
      }
      if (mode === 'practice' && authority) {
        if (checkPracticeClock()) return false;
        const revision = snapshot.revision;
        try {
          authority.act(authority.hostSeat, revision, action);
          publish();
          return true;
        }
        catch (error) {
          if (authority.revision !== revision) publish();
          toast(error.message);
          return false;
        }
      }
      return false;
    }
  });
  if (mode === 'host' || mode === 'guest' || mode === 'public') {
    const game = $('game');
    chat.attach(game.querySelector('.g-nav-actions'), game.querySelector('.g-match-final'));
  }
  accountUI.attach($('game').querySelector('.g-nav-actions'));
  drawAudience();
}

// Roster updates must not restart a bid clock or unlock a play awaiting confirmation.
function publishAudience(joinedId) {
  const nextDeal = expectedChipTable();
  for (const id of authority.connections.keys()) {
    const view = authority.viewFor(id);
    const packet = id === joinedId ? {type:'state', view:{...view,hostTransfer:true,chipHost:roomAccounts.get(null),nextDeal,nextRound:nextRound.state},sentAt:Date.now()} :
      {type:'audience', spectators:view.spectators, reservation:view.reservation,nextDeal};
    transport.send(id, packet);
  }
  snapshot = authority.hostView();
  drawAudience();
  backups?.share(); publicListing?.refresh();
}

function expectedChipTable() {
  if (mode !== 'host' || (authority.round && authority.round.phase !== 'result') || authority.hostView().scoreboard.complete) return null;
  authority.prepareSelectableModels();
  const {seats, firstSeat} = authority.plannedTable();
  return {firstSeat, seats:seats.map(p => ({name:p.name, bot:Boolean(p.bot)}))};
}

function schedulePracticeBot(delay) {
  clearTimeout(practiceTurnTimer);
  botDueAt = performance.now() + delay;
  practiceTurnTimer = setTimeout(() => { botDueAt = null; takeBotTurn(); }, delay);
}

function checkPracticeClock() {
  if (mode === 'practice' && snapshot?.game?.misdealRevealPending) {
    // A backgrounded tab may wake before its reveal timer runs.
    publish();
    return true;
  }
  const deadline = mode === 'practice' ? authority?.activeTurnDeadline : null;
  if (!Number.isFinite(deadline)) return false;
  clearTimeout(practiceTurnTimer);
  const remaining = deadline - Date.now();
  if (remaining > 0) {
    practiceTurnTimer = setTimeout(checkPracticeClock, remaining);
    return false;
  }
  if (!authority.assistExpiredTurn()) return false;
  toast('시간이 지나 AI가 이번 차례를 대신했습니다.', 2500);
  publish();
  return true;
}

function publish() {
  clearTimeout(practiceTurnTimer);
  botDueAt = null;
  if (authority.round?.phase !== 'result') nextRound.sync(null);
  const nextDeal = expectedChipTable();
  for (const id of authority.connections.keys()) {
    transport?.send(id,{type:'state',view:{...authority.viewFor(id),hostTransfer:true,chipHost:roomAccounts.get(null),nextDeal,nextRound:nextRound.state},sentAt:Date.now()});
  }
  snapshot = authority.hostView();
  draw();
  backups?.share(); publicListing?.refresh();
  if (mode === 'practice') {
    if (snapshot.game?.misdealRevealPending) {
      practiceTurnTimer = setTimeout(publish, Math.max(0, authority.practiceRevealUntil - Date.now()));
      return;
    }
    checkPracticeSetting(authority);
    if (authority.botTurn) schedulePracticeBot(botTurnDelay(snapshot.game, authority.pace));
    else checkPracticeClock();
  }
}

function checkPracticeSetting(session) {
  const position = session.settingCheckPosition();
  if (settingAnalysis?.position === position) return;
  settingAnalysis?.worker?.terminate();
  settingAnalysis = null;
  if (!position) return;
  const task = settingAnalysis = {position, worker:null};
  const finish = verdict => {
    if (settingAnalysis !== task || session !== authority) return;
    task.worker?.terminate();
    settingAnalysis = null;
    if (session.finishSettingCheck(position, verdict) && !session.botTurn) {
      snapshot = session.hostView();
      draw();
    }
  };
  const retryLocally = async () => {
    if (settingAnalysis !== task) return;
    task.worker?.terminate();
    try {
      const {analyzeSetting} = await import('./table-claim.js');
      if (settingAnalysis === task) finish(analyzeSetting(position,{maxWork:300}));
    } catch { finish(null); }
  };
  try {
    const worker = task.worker = new Worker(new URL(`./claim-worker.js?v=${VERSION}`, import.meta.url), {type:'module'});
    worker.onmessage = event => finish(event.data);
    worker.onerror = event => { event.preventDefault(); retryLocally(); };
    worker.onmessageerror = retryLocally;
    worker.postMessage({position});
  } catch {
    retryLocally();
  }
}

function takeBotTurn() {
  const session = authority;
  if (!session?.botTurn) return;
  if (session.tryBotClaim()) {
    publish();
    return;
  }
  const revision = session.revision;
  // Each decision has its own random stream, including when the worker must retry locally.
  const seed = crypto.getRandomValues(new Uint32Array(1))[0];
  function finish(action, memory) {
    // The room can change while the worker is thinking, for example when a guest leaves.
    if (authority !== session || session.revision !== revision || !session.botTurn) return;
    if (!session.tryBotClaim()) session.runBot(action, seed, memory);
    publish();
  }
  if (workerUnavailable) {
    finish();
    return;
  }
  function fallback(event) {
    if (authority !== session || (event && event.currentTarget !== botWorker)) return;
    event?.preventDefault();
    botWorker?.terminate();
    botWorker = null;
    workerUnavailable = true;
    finish();
  }
  try {
    const request = session.botRequest(seed);
    botWorker ??= new Worker(new URL(`./bot-worker.js?v=${VERSION}`, import.meta.url), {type:'module'});
    botWorker.onmessage = event => {
      const {data} = event;
      if (data?.revision !== revision) return;
      // Older cached workers compute every turn using the original search model.
      if (data.modelId !== request.modelId || ('memory' in request && !Object.hasOwn(data, 'memory'))) { fallback(event); return; }
      finish(data.action, data.memory);
    };
    botWorker.onerror = fallback;
    botWorker.onmessageerror = fallback;
    botWorker.postMessage(request);
  } catch {
    fallback();
  }
}
async function startRound() {
  if (departureHand) return false;
  if (mode === 'public') return Boolean(await publicAction('start'));
  if (mode === 'practice') {
    authority.prepareSelectableModels();
    authority.start();
    publish();
    window.scrollTo(0,0);
    return true;
  }
  if (mode !== 'host' || preparing) return false;
  if (missingPeers.size) { toast('참가자들이 테이블에 다시 연결되고 있습니다.'); return false; }
  if (!roomAccounts.get(null)) { toast('칩 대국을 시작하려면 로그인한 참가자가 필요합니다.'); return false; }
  const table = authority;
  let pending;
  try {
    table.prepareSelectableModels();
    const plan = table.plannedTable();
    const spec = chipManifest(plan, roomCode, roomAccounts.get(null), roomAccounts);
    const guestSeats = plan.seats.filter(p => !p.bot && p.id != null);
    const consent = consentWindow(guestSeats.map(p => p.id), spec.handId);
    pending = preparing = {consent, spec, departed:new Set(), denied:new Set()};
    $('room').inert = $('game').inert = true;
    // Guest departures and seat edits are applied after the server confirms
    // the deal, so the roster cannot change halfway through its commit.
    const revision = table.revision;
    guestSeats.forEach(p => transport.send(p.id,{type:'chip-offer',spec}));
    toast('참가자 계정과 칩 잔액을 확인하는 중입니다.');
    await Promise.all([consent.ready, chipRequest({...spec, op:'ready'}).catch(error => {
      if (error.code === 'insufficient_chips') pending.denied.add(null);
      throw error;
    })]);
    if (preparing !== pending || table.revision !== revision) throw new Error('자리가 바뀌었습니다. 다시 시작해 주세요.');
    await roomChat.archive.linkHand(spec.handId);
    if (preparing !== pending || table !== authority) return false;
    pending.committing = true;
    backups?.share();
    let initial;
    try { initial = await chipRequest({...spec, op:'start'}); }
    catch (error) {
      // A lost response can follow a successful database commit. Recover the
      // same ID; a new deal must never replace a hand already charged.
      initial = await chipRequest({op:'view', handId:spec.handId}).catch(() => null);
      if (!initial) throw error;
    }
    if (preparing !== pending) return;
    publicReader?.close(); publicReader = null; inheritedHand = null;
    table.startChipHand(initial);
    trackChipHand(spec.handId, initial);
    publish();
    window.scrollTo(0,0);
    return true;
  } catch (error) {
    if (table === authority) handleChipError(error);
    return false;
  } finally {
    if (pending && preparing === pending) {
      preparing = null;
      backups?.share();
      $('room').inert = $('game').inert = false;
      pending.consent.close();
      pending.denied.forEach(id => table.sitOut(id));
      pending.departed.forEach(id => { table.removeGuest(id); roomAccounts.delete(id); });
      if (pending.denied.size || pending.departed.size) publish();
    }
  }
}

// Public chip tables run their AI on the server. Only a local host needs this engine.
const loadSession = () => import('./session.js');
function openPracticeSetup() {
  const replay = mode === 'practice' && authority?.round?.phase === 'result';
  const board = replay ? snapshot.scoreboard : null;
  const canSetLimit = !replay || board.complete;
  modal('연습 게임 설정', '<form id="practice-setup">' +
    (canSetLimit ? seriesPicker(board?.roundLimit) : seriesSummary(board)) +
    paceSetting(replay ? authority.pace : roomPreferences().pace) + modelSettings(replay ? authority.modelChoice : undefined,canSetLimit) +
    ruleEditor(replay ? activeRules() : DEFAULT_RULES) +
    '<button type="submit" class="primary-button form-submit" id="start-practice">연습 시작</button></form>');
  if (!replay) void loadSession().catch(() => {}); // Prefetch while the player chooses options.
  $('practice-setup').onsubmit = async event => {
    event.preventDefault();
    const rules = readRules(event.currentTarget);
    const modelChoice = event.currentTarget.elements.modelChoice?.value ?? authority?.modelChoice;
    const pace = normalizeGameSpeed(event.currentTarget.elements.pace.value);
    rememberRoom({pace});
    if (replay) {
      authority.returnToRoom();
      authority.setPace(pace);
      if (canSetLimit) authority.setRoundLimit(selectedLimit(event.currentTarget));
      authority.setRules(rules);
      authority.setModelChoice(modelChoice);
    } else {
      const form = event.currentTarget, button = form.querySelector('#start-practice'), revision = dialogRevision;
      if (button.disabled) return;
      button.disabled = true;
      button.textContent = '연습 준비 중…';
      let HostSession;
      try { ({HostSession} = await loadSession()); }
      catch {
        if (dialogRevision === revision) {
          button.disabled = false;
          button.textContent = '연습 시작';
          toast('연습 게임을 불러오지 못했습니다. 다시 시도해 주세요.');
        }
        return;
      }
      if (dialogRevision !== revision || !$('modal').open) return;
      pauseDirectory();
      mode = 'practice';
      authority = new HostSession(nickname, rules, undefined, selectedLimit(form), {pace, modelChoice, practiceReplay:true});
    }
    closeModal();
    startRound();
  };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));

async function recoverRoom(ticket, name, code, intent) {
  if (reconnecting || !ticket) return;
  const token = generation, controller = new AbortController();
  reconnecting = controller;
  const deadline = setTimeout(() => {
    if (reconnecting === controller && generation === token) stopSession('방장과 다시 연결하지 못해 로비로 돌아왔습니다.');
  },60000);
  transport = null; acceptedOffer = null;
  toast('방장이 나가서 테이블을 다시 연결하고 있습니다.',5000);
  try {
    const index = Math.max(0,ticket.order.indexOf(ticket.self));
    await sleep(Math.min(index,8)*330);
    while (generation === token && !controller.signal.aborted) {
      const options = {recovery:ticket,publicRoom:ticket.table.publicRoom,intent,slot:ticket.slot,signalRoute:ticket.signalRoute};
      try {
        await connectRoom('create',name,code,controller.signal,options);
        return;
      } catch { /* The active host or another successor may own the room. */ }
      if (generation !== token || controller.signal.aborted) return;
      try {
        // A previous-version successor can only serve the original room code.
        if (ticket.slot && ticket.signalRoute) {
          const rooms = await listPublicRooms({signal:controller.signal});
          options.signalRoute = rooms.find(room => room.slot === ticket.slot)?.signalRoute;
        }
        await connectRoom('join',name,code,controller.signal,options);
        return;
      } catch { /* The successor may still be restoring its table. */ }
      await sleep(1300 + Math.random()*450 + Math.min(index,5)*200);
    }
  } finally { clearTimeout(deadline); if (reconnecting === controller) reconnecting = null; }
}

async function passObserverHost(session,name,code,signalRoute) {
  if (authority !== session || roomAccounts.get(null) || leavingGeneration === generation ||
      ![...roomAccounts].some(([id,actor]) => id !== null && actor)) return;
  const token = generation;
  leavingGeneration = token;
  try {
    if (!await backups.giveToNext() || generation !== token) return;
    publicListing?.stop(); publicListing = null;
    stopSession(null, {returnToObserver:true});
    const controller = new AbortController();
    pendingConnect=controller;
    const deadline=setTimeout(() => {
      if (pendingConnect === controller) stopSession('관전석에 연결하지 못했습니다. 로비에서 다시 관전할 수 있습니다.');
    },60000);
    try {
      while (!controller.signal.aborted && pendingConnect===controller) {
        try { await connectRoom('join',name,code,controller.signal,{publicRoom:true,intent:'watch',signalRoute}); return; }
        catch { await sleep(1400); }
      }
    } finally {
      clearTimeout(deadline);
      if (pendingConnect===controller) stopSession('관전석에 연결하지 못했습니다. 로비에서 다시 관전할 수 있습니다.');
    }
  } finally { if (leavingGeneration === token) leavingGeneration=null; }
}

function followInheritedHand(session, handId, store) {
  inheritedHand = handId;
  publicReader?.close();
  let passed = false, claiming = false;
  publicReader = followChipHand(chipRequest,handId,'watch',data => {
    if (session !== authority || handId !== inheritedHand) return;
    if (session.syncChipHand({...data,publicGame:data.game})) publish();
    if (passed || claiming || data.game.result) return;
    claiming = true;
    chipRequest({op:'room-takeover',handId,term:store.term,credential:store.credential}).then(reply => {
      if (session !== authority || handId !== inheritedHand) return;
      passed = true;
      if (session.syncChipHand(reply)) publish();
      chipReader?.wake(reply.revision);
    }).catch(() => {}).finally(() => { claiming=false; });
  },error => { if (session === authority) toast(error.message); });
  publicReader.start();
  trackChipHand(handId);
}

async function connectRoom(kind, name, code, signal, {roundLimit, publicRoom, intent, autoSeatAccount, slot=null, recovery=null, signalRoute, onProgress, peerTimeout=10000}) {
  const token = recovery ? generation : ++generation;
  memberKey ??= crypto.randomUUID()+crypto.randomUUID();
  const active = () => token === generation && !signal.aborted;
  let link;
  pauseDirectory();
  if (kind === 'create') {
    const {HostSession} = await loadSession();
    if (!active()) return;
    const preferences = roomPreferences();
    let session, committedDeal;
    const createSession = () => new HostSession(name, preferences.rules, undefined, roundLimit,
      {publicRoom, hostSpectator:intent === 'watch' && !(autoSeatAccount && autoSeatAccount === accountClient.state.user?.id),
        pace:preferences.pace, modelChoice:preferences.modelChoice});
    let store;
    let reservedPublic = false, reservedPrivate = false;
    if (!recovery && slot) {
      store = createRoomChatStore(accountClient,code);
      const claim = await reserveDirectoryRoom(accountClient,{store,code,slot,name,hostName:name});
      if (!active()) {
        if (claim.claimed) releaseUnusedRoom(store,code);
        return;
      }
      signalRoute = claim.signalRoute;
      if (!claim.claimed) {
        return connectRoom('join',name,code,signal,{roundLimit,publicRoom,intent,autoSeatAccount,slot,signalRoute,onProgress});
      }
      reservedPublic = true;
    }
    session = recovery ? HostSession.takeOver(recovery.table,recovery.self) : createSession();
    try {
    // Finish opening a newly claimed public room before its signaling ID can
    // accept another browser. A concurrent entrant can retry a missing host.
    if (reservedPublic) await store.open();
    if (!active()) throw new Error('테이블 연결을 취소했습니다.');
    link = await hostRoom({
      signal, signalRoute, reclaimCode:recovery || slot ? code : null, waitForCode:reservedPublic,
      onJoin(id, guestName, guestIntent, accountId, meta) {
        if (!active() || authority !== session) return '테이블을 준비하고 있습니다. 잠시 후 다시 시도해 주세요.';
        if (preparing) return '새 판의 배패를 준비하고 있습니다. 잠시 후 입장해 주세요.';
        if (guestIntent !== 'watch' && !accountIdValid(accountId)) return '새로고침하고 인증된 게임 계정으로 입장해 주세요.';
        if (meta?.roomId && meta.roomId !== chatRoomId) return '이미 종료된 테이블입니다.';
        const returning = meta?.roomId === chatRoomId && missingPeers.has(id);
        if (!returning && guestIntent !== 'watch' && [...roomAccounts.values()].includes(accountId)) return '이미 이 계정이 테이블에 있습니다.';
        // Earlier clients can take a seat but cannot display an observer projection.
        if (publicRoom && guestIntent === undefined && (session.round || session.players.every(Boolean))) {
          return '로비를 새로고침한 뒤 관전하거나 다음 판을 예약해 주세요.';
        }
        const revision = session.revision;
        const reason = returning ? null : session.addGuest(id,guestName,guestIntent);
        if (reason) return reason;
        if (accountIdValid(accountId)) roomAccounts.set(id,accountId);
        if (meta?.canInherit) backups.include(id,roomAccounts.get(id));
        if (returning) missingPeers.delete(id);
        if (session.revision === revision) publishAudience(id);
        else publish();
        deliverRoomHistory(id);
        if (returning && !missingPeers.size) { backups.finishGrace(); publish(); }
        if (meta?.canInherit && roomAccounts.get(id) && !roomAccounts.get(null)) {
          setTimeout(() => passObserverHost(session,name,code,signalRoute),300);
        }
        return true;
      },
      onMessage(id, packet) {
        if (!active() || !packet || !session.connections.has(id)) return;
        const seat = session.seatFor(id);
        if (packet.type === 'chip-answer') {
          if (preparing?.spec.handId === packet.handId) {
            const error = new Error((session.nameFor(id) || '참가자') + '님의 참가 확인을 마치지 못했습니다.');
            if (preparing.consent.answer(id,packet.accepted === true,error) && packet.reason === 'insufficient_chips') preparing.denied.add(id);
          }
          return;
        }
        if (packet.type === 'chip-wake') { if (packet.handId === session.chipHandId) { chipReader?.wake(packet.revision); publicReader?.wake(packet.revision); } return; }
        if (packet.type === 'reserve-departure') {
          const revision = session.revision;
          const accepted = !preparing && session.setGuestDeparture(id, packet.handId, packet.wanted);
          if (packet.wanted === false) transport?.send(id,{type:'cancel-departure',handId:packet.handId,accepted});
          if (session.revision !== revision) publish();
          return;
        }
        if (handleRoomChatPacket(id,packet)) return;
        try {
          if (preparing) throw new Error('배패를 준비하고 있습니다. 잠시 후 다시 시도해 주세요.');
          if (packet.type === 'reservation') {
            applyReservation(session, id, packet.wanted, packet.accountId);
          } else if (packet.type === 'take-seat') {
            applyReservation(session, id, true, packet.accountId, packet);
          } else if (packet.type === 'lobby-watch' && publicRoom && seat >= 0 && !session.round) {
            if (packet.revision !== session.revision) throw new Error('자리가 바뀌었습니다. 다시 선택해 주세요.');
            if (session.sitOut(id)) publish();
          } else if (seat < 0) return;
          else if (packet.type === 'seat-choice') {
            if (applySeatChoice(session, id, packet)) publish();
          }
        } catch (error) {
          transport.send(id,{type:'error',message:error.message});
        }
      },
      onLeave(id) {
        if (!active()) return;
        backups?.remove(id);
        if (preparing) {
          preparing.departed.add(id);
          preparing.consent.answer(id,false,new Error('참가자 연결이 종료되었습니다. 다시 시작해 주세요.'));
          return;
        }
        roomAccounts.delete(id);
        const seat = session.seatFor(id);
        const name = session.nameFor(id);
        const revision = session.revision;
        session.removeGuest(id);
        if (name && seat >= 0) toast(name + '님이 나갔습니다.' + (session.round && !session.round.result ? ' AI가 이어서 플레이합니다.' : ''));
        if (revision === session.revision) publishAudience();
        else publish();
      },
      onError(error) { if (active()) toast(error.message); }
    });
    store ??= createRoomChatStore(accountClient,link.code,recovery?.roomId,recovery?.credential);
    if (recovery) {
      if (!await store.claim(recovery.term)) throw new Error('방장 변경을 기다리고 있습니다.');
      if (recovery.pendingHand && recovery.pendingHand !== session.chipHandId) {
        try {
          const data = await chipRequest({op:'watch',handId:recovery.pendingHand});
          if (data.handId === recovery.pendingHand && data.game?.seat === -1) committedDeal={...data,publicGame:data.game};
        } catch (error) {
          if (error.status !== 404) throw error;
        }
        if (committedDeal) session=HostSession.takeOver(recovery.table,recovery.self,committedDeal);
      }
    } else if (!reservedPublic) {
      await reserveDirectoryRoom(accountClient,{store,code:link.code,slot:null,hostName:name});
      reservedPrivate = true;
    }
    await store.open();
    if (!active()) throw new Error('테이블 연결을 취소했습니다.');
    } catch (error) {
      link?.close();
      if ((reservedPublic || reservedPrivate) && store) releaseUnusedRoom(store,link?.code ?? code);
      throw error;
    }
    mode = 'host';
    authority = session;
    transport=link; roomCode=link.code;
    startHostChat(link.code,store.id,{store});
    roomAccounts.clear();
    roomAccounts.set(null, accountClient.state.user?.id ?? null);
    publicListing = watchDirectoryRoom(accountClient,{store,getSummary:()=>publicRoom ? {...session.publicSummary(),signalRoute} : null,
      canReleaseOnPageHide:()=>authority === session && session.connections.size === 0,
      onError:error=>{if(active()) toast(error.message);}});
    backups = hostBackups(store,{send:link.send,grace:Boolean(recovery),
      priority:id => (roomAccounts.get(id) ? (session.seatFor(id)>=0 ? 0 : 1) : 2) +
        (session.isDeparting(id) ? 5 : 0),
      checkpoint:()=>({table:session.handoffState(),slot,signalRoute,pendingHand:preparing?.committing ? preparing.spec.handId : null,
        paused:nextRound.state?.status === 'paused'}),onError:error=>{if(active()) toast(error.message);}});
    if (recovery) {
      pausedAfterTransfer = recovery.paused ? session.chipHandId : null;
      missingPeers = new Set(session.connections.keys());
      if (!missingPeers.size) backups.finishGrace();
      clearTimeout(restoreTimer);
      restoreTimer=setTimeout(() => {
        if (session !== authority) return;
        for (const id of missingPeers) session.removeGuest(id);
        missingPeers.clear(); backups.finishGrace(); publish();
        if (resultKey()) {
          nextRound.sync(resultKey());
          if (pausedAfterTransfer === resultKey()) { pausedAfterTransfer=null; nextRound.pause(); }
        }
      },20000);
      if (session !== authority) return;
      if (session.chipHandId) followInheritedHand(session,session.chipHandId,store);
      backupTicket=null;
    } else rememberRoom({roundLimit});
  } else {
    if (!recovery && mode !== 'spectate') mode = 'joining';
    link = await joinRoom(code,name,{
      signal, intent, signalRoute, accountId:accountClient.state.user?.id, memberKey,returnRoom:recovery?.roomId,
      ...(onProgress ? {onProgress,timeout:peerTimeout} : {}),
      onMessage(packet) {
        if (!active()) return;
        if (validBackup(packet) && (!chatRoomId || chatRoomId === packet.roomId) &&
            (!backupTicket || packet.term >= backupTicket.term)) { backupTicket=packet; return; }
        if (packet?.type === 'cancel-departure' && departureHand === packet.handId && packet.handId === currentHandKey()) {
          if (packet.accepted) {
            clearTimeout(departureTimer);
            departureHand = null;
            draw();
            toast('나가기 예약을 취소했습니다.');
          } else toast('이미 이번 판의 정산이 끝났습니다.');
          return;
        }
        if (packet?.type === 'table-pace' && snapshot?.chipHandId === packet.handId &&
            normalizeGameSpeed(packet.pace) === packet.pace) {
          snapshot.pace = packet.pace;
          if (snapshot.game?.result) paintTableSettings(chipReader, snapshot);
          else chipReader?.wake(packet.revision);
          return;
        }
        if (packet?.type === 'next-round' && snapshot?.game?.phase === 'result' &&
            packet.nextRound?.key === snapshot.chipHandId) {
          snapshot.nextRound = receivedCountdown(packet.nextRound, snapshot.chipHandId, packet.sentAt);
          if (mode === 'guest') draw();
          return;
        }
        if (roomChat.receive(packet)) { chatRoomId=roomChat.id; return; }
        if (packet?.type === 'chip-offer' && mode === 'guest') {
          approveChipOffer(packet.spec, token);
          return;
        }
        if (packet?.type === 'audience' && snapshot) {
          snapshot.spectators = packet.spectators;
          snapshot.reservation = packet.reservation;
          snapshot.nextDeal = packet.nextDeal;
          if (mode === 'guest') drawAudience();
          return;
        }
        if (packet?.type === 'error') { toast(packet.message); if (mode === 'guest') draw(); return; }
        if (packet?.type === 'state') {
          // A host can already be in the waiting room or the next hand while
          // this tab wakes up. Finish showing the reserved hand's own receipt.
          if (departureHand && packet.view?.chipHandId !== departureHand) { chipReader?.wake(); return; }
          if (mode === 'spectate' && watchOnlyRoom) mode = 'joining';
          snapshot = packet.view;
          snapshot.nextRound = receivedCountdown(snapshot.nextRound, snapshot.chipHandId, packet.sentAt);
          if (!snapshot.chipHost && !snapshot.hostTransfer && intent !== 'watch') {
            stopSession('이 방은 이전 버전입니다. 새 버전의 방에서 칩 대국에 참가해 주세요.');
            return;
          }
          if (snapshot.chipHandId) trackChipHand(snapshot.chipHandId, null, snapshot.chipRevision);
          else if (chipReader) { chipReader.close(); chipReader = null; }
          if (mode === 'guest') draw();
        }
      },
      onClose(reason,removed) {
        if (!active()) return;
        if (!removed && mode === 'guest' && backupTicket) {
          void recoverRoom(backupTicket,name,code,intent);
          return;
        }
        if (mode === 'guest' && snapshot?.chipHandId && snapshot.game && chipReader?.handId === snapshot.chipHandId) {
          // The room channel has closed. The same authenticated reader still owns the live seat.
          mode = 'resume';
          transport = null;
          acceptedOffer = null;
          resetRoomChat();
          snapshot.nextRound = null;
          snapshot.nextDeal = null;
          if (chipReader.current) snapshot = serverOnlySnapshot(chipReader.current);
          chipReader.wake();
          draw();
          toast(chipReader.current?.game.result || snapshot.game?.result ? '방이 닫혔습니다. 이번 판의 정산 결과를 확인할 수 있습니다.' :
            '방장과의 연결이 종료되었습니다. 현재 판은 게임 서버에서 계속 진행됩니다.');
          return;
        }
        stopSession(reason);
      },
      onError(error) { if (active()) toast(error.message); }
    });
    if (!active()) { link.close(); return; }
    mode = 'guest';
    if (autoSeatAccount && autoSeatAccount === accountClient.state.user?.id && snapshot?.supportsOpenSeatChoice &&
        snapshot.spectator && !snapshot.game && !snapshot.reservation) {
      const target = snapshot.players.indexOf(null);
      // Older public hosts accept the observed seat and revision. Newer hosts
      // can choose another open seat if two entrants saw the same roster.
      if (target >= 0) link.send({type:'take-seat',autoSeat:true,target,revision:snapshot.revision,accountId:autoSeatAccount});
    }
  }
  roomCode = link.code;
  watchOnlyRoom = null;
  transport = link;
  if (pendingConnect?.signal === signal) pendingConnect = null;
  if ($('modal').open) $('modal').close();
  if (authority) publish();
  else if (snapshot) draw();
  else { showScreen('room'); $('room').textContent = '참가자 정보를 받고 있습니다…'; }
  window.scrollTo(0,0);
}

async function publicAction(op, fields) {
  const lobby = publicLobby;
  if (!lobby) return null;
  try { return await lobby.send(op,fields); }
  catch (error) {
    if (lobby === publicLobby) { toast(error.message); draw(); lobby.wake(); }
    return null;
  }
}

async function savePublicSetting(key,value) {
  if (await publicAction('settings',{key,value})) rememberRoom({[key]:value});
}

async function confirmPublicOffer(lobby, offer) {
  if (leavingGeneration===generation || publicOffer?.handId === offer.handId) return;
  const account = lobby.account;
  if (account !== accountClient.state.user?.id || !accountIdValid(offer.handId) ||
      !mayConfirmPublicDeal(snapshot,offer,roomCode,account)) return;
  publicOffer = offer;
  let accepted = false;
  try {
    const consent = {...offer,op:'ready'};
    try { await chipRequest(consent); }
    catch (error) {
      // A lost receipt can follow a successful one-hand approval. Retrying
      // the same manifest is safe while this seat remains in the same deal.
      if ((error.status && error.status < 500 && error.status !== 429) ||
          publicLobby !== lobby || publicOffer !== offer || account !== accountClient.state.user?.id ||
          !mayConfirmPublicDeal(snapshot,offer,roomCode,account)) throw error;
      await chipRequest(consent);
    }
    accepted = leavingGeneration!==generation && publicOffer === offer && account === accountClient.state.user?.id &&
      mayConfirmPublicDeal(snapshot,offer,roomCode,account);
  } catch (error) { if (publicLobby === lobby) handleChipError(error); }
  try {
    if (publicLobby === lobby && publicOffer === offer) await lobby.send('ready',{handId:offer.handId,accepted});
  } catch (error) {
    if (publicLobby === lobby && publicOffer === offer) { publicOffer = null; toast(error.message); }
  }
}

async function enterServerLobby(name, room, signal, {initialRoomId,watchOnly = false} = {}) {
  await (accountClient.identityReady ?? accountClient.ready);
  signal.throwIfAborted();
  const account = accountClient.state.user?.id ?? null;
  let previousView = '', previousNotice, joined = false;
  const lobby = openPublicLobby({
    slot:room.slot, credential:lobbyCredential(room.slot,account),initialRoomId,
    activity:presence.marker,
    request:(payload,requestSignal) => requestPublicLobby(accountClient,payload,requestSignal,account),
    delay:() => document.hidden ? 15000 : snapshot?.game && !snapshot.game.result ? 4500 : 2400,
    onError(error) {
      if (publicLobby !== lobby) return;
      if (error.status === 410) {
        const handId=snapshot?.chipHandId,owner=replayOwner(),active=!snapshot?.spectator;
        stopSession();const exited=generation;
        systemNotice(error.code==='TABLE_IDLE'?idleNotice:error.code==='NO_CHIPS'?bustNotice():'테이블 연결이 만료되었습니다. 다시 입장해 주세요.');
        if(handId && owner && active) void chipRequest({op:'view',handId}).then(data=>{
          if(owner!==replayOwner() || !data.game?.result)return;
          personalRecorder.accept(owner,data);
          if(exited===generation && mode==='lobby' && settledWithoutChips(data)){
            systemNotice(bustNotice(data));void accountClient.refreshWallet();
          }
        }).catch(()=>{});
      }
      else if(error.code==='SESSION_REPLACED'){stopSession();systemNotice(error.message);verifyLogin();}
      else if (error.status === 401) stopSession('로그인 상태를 확인한 뒤 테이블에 다시 입장해 주세요.');
      else toast(error.message);
    },
    onState(data) {
      if (!joined) {
        signal.throwIfAborted();
        if (account !== (accountClient.state.user?.id ?? null)) throw new Error('계정이 변경되었습니다. 다시 입장해 주세요.');
        joined = true;
        generation++;
        publicLobby = lobby;
        mode = 'public';
        roomCode = room.code;
        const url = new URL(location.href);
        url.searchParams.set('room',roomCode);
        history.replaceState(null,'',url);
        try {
          sessionStorage.setItem('mighty-public-visit',JSON.stringify({roomId:data.roomId,code:roomCode,account}));
        } catch {}
        chatRoomId = data.roomId;
        chat.enterRoom(chatRoomId,account);
        if (pendingConnect?.signal === signal) pendingConnect = null;
        if ($('modal').open) closeModal();
        pauseDirectory();
        window.scrollTo(0,0);
      }
      if (publicLobby !== lobby) return;
      const view = data.view;
      // A countdown in the response uses the server's clock. Convert only
      // when installing a changed view so polling doesn't reset the timer.
      const fingerprint = JSON.stringify([view,data.isHost]);
      if (fingerprint !== previousView) {
        previousView = fingerprint;
        const sameHand = snapshot?.chipHandId && snapshot.chipHandId === view.chipHandId;
        const ownResult = view.game?.result && chipReader?.current?.seat >= 0;
        const sameReader = sameHand && chipReader && (ownResult ||
          (snapshot.spectator === view.spectator && snapshot.seat === view.seat));
        if (!sameReader) { chipReader?.close(); chipReader = null; }
        if (view.departing) departureHand = view.chipHandId;
        else if (!(sameHand && view.game?.result && departureHand === view.chipHandId)) departureHand = null;
        snapshot = {...view,isHost:data.isHost ?? view.isHost,
          nextRound:receivedCountdown(view.nextRound,view.chipHandId,data.serverNow)};
        if (view.chipHandId && !sameReader) trackChipHand(view.chipHandId);
        else if (sameReader && Number.isSafeInteger(view.chipRevision)) chipReader.wake(view.chipRevision);
        if (view.dealNotice && view.dealNotice !== previousNotice) toast(view.dealNotice);
        previousNotice = view.dealNotice;
        draw();
        if ($('modal').open) pauseCountdownForDialog();
      }
      for (const msg of data.messages ?? []) chat.receive(msg,msg.own);
      if (data.offer) void confirmPublicOffer(lobby,data.offer);
      else publicOffer = null;
    }
  });
  lobby.account = account;
  try {
    if (initialRoomId) await lobby.send('poll',{},signal);
    else await lobby.send('join',{name:accountClient.state.user ? tableName(accountClient.state.user.nickname) : name,preferences:roomPreferences(),watchOnly},signal);
    lobby.schedule();
  } catch (error) {
    lobby.close();
    if (publicLobby === lobby) stopSession();
    if (room.phase === 'empty' && !account && error.status === 401) error.code = 'host_login';
    throw error;
  }
}

async function enterPublicTable(name, code, signal, options, showStatus) {
  // Resolve the permanent slot at submit time. An earlier listing may describe
  // a room that closed while the nickname form was open.
  pauseDirectory();
  if (directoryReleases.has(code)) {
    showStatus('이 테이블의 이전 연결을 정리하는 중…');
    await directoryReleases.get(code);
  }
  const started = Date.now();
  let failedRoom;
  for (let attempt = 0; attempt < 4; attempt++) {
    signal.throwIfAborted();
    const rooms = await listPublicRooms({signal});
    signal.throwIfAborted();
    listedRooms = rooms;
    renderPublicTables(rooms);
    const room = rooms.find(entry => entry.slot === options.slot && entry.code === code);
    if (!room) throw new Error('공개 테이블 목록을 다시 확인해 주세요.');
    if (!options.watchHandId && room.serverLobby === true) {
      showStatus('공개 테이블에 입장 중…');
      try { return await enterServerLobby(name,room,signal); }
      catch (error) {
        if (error.code === 'LEGACY_PUBLIC_ROOM' && attempt < 3) continue;
        throw error;
      }
    }
    const watchAfterFailure = canWatchAfterHostFailure(failedRoom, room);
    if (room.phase === 'settling' || options.watchHandId || watchAfterFailure) {
      // The hand on the tile may have finished while the entry form was open.
      // Follow that deal through its result even if the permanent slot is already free.
      const handId = options.watchHandId ?? room.watchHandId ?? room.liveHandId;
      showStatus('진행 중인 판에 관전으로 연결 중…');
      let data;
      try {
        data = await readPublicHand(chipRequest,code,handId,signal);
      } catch (error) {
        if (!watchAfterFailure || signal.aborted || error.status !== 404 || attempt === 3) throw error;
        failedRoom = null;
        continue;
      }
      ++generation;
      activeRead = null;
      mode = 'spectate';
      roomCode = code;
      watchOnlyRoom = watchAfterFailure ? {code,slot:room.slot} : null;
      if (pendingConnect?.signal === signal) pendingConnect = null;
      if ($('modal').open) closeModal();
      trackChipHand(handId,data);
      if (watchAfterFailure) toast('대기실에 연결되지 않아 진행 중인 판을 관전합니다.');
      window.scrollTo(0,0);
      return;
    }
    const empty = room.phase === 'empty';
    await (accountClient.identityReady ?? accountClient.ready);
    signal.throwIfAborted();
    if (empty && !accountClient.state.user) throw Object.assign(
        new Error('빈 테이블을 처음 열려면 이메일 인증을 마친 계정으로 로그인해 주세요. 열린 테이블은 로그인 없이 관전할 수 있습니다.'),
        {code:'host_login'});
    if (failedRoom && !empty && !room.liveHandId && (attempt === 3 || Date.now()-started >= 8000)) break;
    showStatus(empty ? '빈 테이블을 여는 중…' : failedRoom ? '대기실 연결을 다시 확인하는 중…' : '대기실에 연결 중…');
    try {
      const actorName = accountClient.state.user ? tableName(accountClient.state.user.nickname) : name;
      const account = accountClient.state.user?.id;
      let autoSeatAccount;
      if (account && (empty || room.phase === 'waiting')) {
        const [wallet,handId] = await Promise.all([accountClient.refreshWallet(),lookupActiveHand()]).catch(() => []);
        if (Number.isSafeInteger(wallet?.balance) && wallet.balance > 0 && handId === null && account === accountClient.state.user?.id) autoSeatAccount = account;
        signal.throwIfAborted();
      }
      return await connectRoom(empty ? 'create' : 'join', actorName, code, signal,
        {...options,intent:'watch',autoSeatAccount,signalRoute:room.signalRoute,onProgress:showStatus,peerTimeout:room.liveHandId ? 5500 : 10000});
    } catch (error) {
      if (!error.retryable || signal.aborted) throw error;
      failedRoom = room;
      if (!room.liveHandId && attempt < 3) await sleep(500 * (attempt+1));
    }
  }
  throw new Error('아직 방장에게 연결되지 않습니다. 다시 시도하거나 다른 테이블을 선택해 주세요.');
}

function publicSlotFromCode(code) {
  const match = /^PUB00([1-4])$/.exec(code);
  return match ? Number(match[1]) : null;
}

async function connectPublicWithDeadline(controller, connect) {
  const {signal} = controller;
  signal.throwIfAborted();
  const deadline = setTimeout(() => controller.abort(new Error('테이블이 응답하지 않습니다. 다시 입장하거나 다른 테이블을 선택해 주세요.')),18000);
  let aborted;
  const cancelled = new Promise((_, reject) => {
    aborted = () => reject(signal.reason);
    signal.addEventListener('abort',aborted,{once:true});
  });
  try {
    return await Promise.race([connect(),cancelled]);
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort',aborted);
  }
}

async function openForm(kind, code = '', publicIntent = null, slot = null, fromPublicList = false) {
  if (mode !== 'lobby' || pendingConnect) return;
  if (kind === 'join' && !slot) {
    slot = publicSlotFromCode(code);
    if (slot) publicIntent = 'enter';
  }
  const clickedRoom = fromPublicList ? listedRooms.find(room => room.slot === slot && room.code === code) : null;
  const watchHandId = clickedRoom?.phase === 'settling' ? clickedRoom.watchHandId : null;
  const opening = ++dialogRevision;
  if (kind === 'create' && !publicIntent && !await mayPlay()) return;
  if (dialogRevision !== opening || mode !== 'lobby') return;
  const profile = kind === 'profile';
  const joining = kind === 'join';
  const title = profile ? '닉네임 변경' : publicIntent ? '테이블 입장' : joining ? '방 참가하기' : '비공개 방 만들기';
  const intro = profile ? '' : '<p>' + (watchHandId ? publicTableName(slot) + '에서 진행 중인 판을 관전합니다.' : publicIntent ? publicTableName(slot) +
    '에 입장할 닉네임을 확인하세요.' :
    joining ? '친구에게 받은 6자리 방 코드를 입력하세요.' : '방 코드로 친구를 초대하세요. 비공개 방은 동시에 6개까지 열 수 있습니다.') + '</p>';
  modal(title, intro + '<form id="setup-form"><label class="field"' + (watchHandId ? ' hidden' : '') + '>닉네임<input id="name-field" name="nickname" maxlength="16" required autocomplete="nickname"></label>' +
    (publicIntent ? '<input type="hidden" id="code-field">' : joining ? '<label class="field">방 코드<input class="code-field" id="code-field" name="code" maxlength="12" placeholder="6자리 코드" required autocomplete="off" spellcheck="false"></label>' : '') +
    (kind === 'create' && !publicIntent ? seriesPicker(roomPreferences().roundLimit) : '') +
    '<div class="form-error" role="alert" id="form-error"></div><button class="primary-button form-submit" id="submit-form">' + (profile ? '저장' : title) + '</button>' +
    (publicIntent ? '<button type="button" class="plain-button form-submit" id="other-tables">다른 테이블 보기</button>' : '') + '</form>');
  if (publicIntent) $('other-tables').onclick = closeModal;
  $('name-field').value = nickname;
  if (accountClient.state.user) $('name-field').readOnly = true;
  if (joining || publicIntent) { $('code-field').value = code; (code ? $('name-field') : $('code-field')).focus(); }
  else { $('name-field').focus(); $('name-field').select(); }
  $('setup-form').onsubmit = async event => {
    event.preventDefault();
    if (pendingConnect) return;
    const name = accountClient.state.user ? tableName(accountClient.state.user.nickname) : $('name-field').value.trim();
    const code = normalizeRoomCode($('code-field')?.value);
    const invalidName = nicknameError(name);
    if (invalidName) { $('form-error').textContent = invalidName; return; }
    if (joining && !/^[A-Z0-9]{6}$/.test(code)) { $('form-error').textContent = '영문과 숫자로 된 6자리 방 코드를 입력해 주세요.'; return; }
    saveName(name);
    if (profile) { closeModal(); return; }
    const controller = new AbortController();
    pendingConnect = controller;
    const submit = $('submit-form'), errorLine = $('form-error');
    submit.disabled = true;
    submit.textContent = '연결 중…';
    $('form-error').textContent = '';
    try {
      const form = event.currentTarget;
      const selectedSlot = slot ?? (joining ? publicSlotFromCode(code) : null);
      if (!selectedSlot && joining && !await mayPlay()) return;
      controller.signal.throwIfAborted();
      const options = {roundLimit:selectedSlot ? roomPreferences().roundLimit : selectedLimit(form),
        publicRoom:Boolean(selectedSlot), slot:selectedSlot, intent:selectedSlot ? 'watch' : 'play', watchHandId};
      if (selectedSlot) {
        await connectPublicWithDeadline(controller,() => enterPublicTable(name,code,controller.signal,options,
          message => { if (!controller.signal.aborted) submit.textContent=message; }));
      } else await connectRoom(kind,name,code,controller.signal,options);
    }
    catch (error) {
      if (pendingConnect === controller && errorLine.isConnected) {
        errorLine.textContent = error.message;
        if (error.code === 'host_login') accountUI.open(error.message);
      }
    } finally {
      if (pendingConnect === controller) {
        pendingConnect = null;
        if (mode === 'joining' && !transport) mode = 'lobby';
        if (mode === 'lobby') refreshDirectory();
        submit.disabled = false;
        submit.textContent = title;
      }
    }
  };
  if (publicIntent) {
    const form = $('setup-form');
    if (watchHandId) { form.requestSubmit(); return; }
    await (accountClient.identityReady ?? accountClient.ready);
    if (mode !== 'lobby' || pendingConnect || !form.isConnected || !$('modal').open || !accountClient.state.user) return;
    $('name-field').value = tableName(accountClient.state.user.nickname);
    $('name-field').readOnly = true;
    if (fromPublicList) form.requestSubmit();
  }
}

$('create-btn').onclick = () => openForm('create');
$('join-btn').onclick = () => openForm('join');
$('practice-btn').onclick = openPracticeSetup;
accountUI = setupAccountUI(accountClient, {onChange:onAccount, async onWithdrawn(owner,oldName) {
  if(!accountIdValid(owner)) return;
  if(!accountClient.state.user && nickname===tableName(oldName)) {
    nickname='플레이어';
    try { if(localStorage.getItem('mighty-nickname')===tableName(oldName)) localStorage.removeItem('mighty-nickname'); } catch {}
  }
  try {
    if(JSON.parse(sessionStorage.getItem('mighty-public-visit'))?.account===owner) sessionStorage.removeItem('mighty-public-visit');
  } catch {}
  // A draft already queued by a previous turn must finish before its owner is cleared.
  await personalRecorder.flush();
  const results=await Promise.allSettled([localReplays.clear(owner),clearDeviceChat(owner)]);
  if(results.some(r=>r.status==='rejected'||r.value!==true))
    toast('회원 탈퇴는 완료됐습니다. 기기 기록이 남아 있다면 브라우저의 사이트 데이터를 지워 주세요.');
}});
$('profile-btn').onclick = () => accountUI.open();
$('leave-chip-hand').onclick = () => {
  if (resumeHand && mode === 'lobby') confirmPreviousHandLeave(resumeHand);
};
$('resume-chip-hand').onclick = async () => {
  if (!resumeHand || mode !== 'lobby') return;
  const handId = resumeHand, userId = accountClient.state.user?.id, token = generation;
  try {
    const data = await chipRequest({op:'view',handId});
    if (mode !== 'lobby' || generation !== token || accountClient.state.user?.id !== userId || data.handId !== handId) return;
    clearTimeout(activeTimer);
    activeRead = settlingHand = null;
    mode = 'resume';
    pauseDirectory();
    trackChipHand(data.handId, data);
  } catch (error) {
    if (mode === 'lobby' && generation === token && accountClient.state.user?.id === userId) {
      toast(error.message); refreshActiveHand();
    }
  }
};

async function approveChipOffer(spec, token) {
  if (!spec || offeredSeat(snapshot, spec, roomCode, accountClient.state.user?.id) < 0) return;
  if (departureHand) {
    transport?.send({type:'chip-answer',handId:spec.handId,accepted:false});
    return;
  }
  if (acceptedOffer) return;
  acceptedOffer = spec.handId;
  let accepted = false, reason;
  try {
    await chipRequest({...spec, op:'ready'});
    accepted = true;
  } catch (error) {
    reason = error.code;
    if (generation === token) handleChipError(error);
  }
  if (generation !== token || acceptedOffer !== spec.handId) return;
  acceptedOffer = null;
  if (offeredSeat(snapshot, spec, roomCode, accountClient.state.user?.id) < 0) accepted = false;
  transport?.send({type:'chip-answer',handId:spec.handId,accepted,reason});
}
const tips = [
  ['마이티 카드','스페이드 A는 모든 카드를 이기는 마이티예요. 스페이드가 기루다일 때는 다이아몬드 A가 마이티가 됩니다.'],
  ['숨은 프렌드','주공이 부른 카드를 가진 사람이 프렌드예요. 그 카드가 테이블에 나오면 모두에게 정체가 공개됩니다.'],
  ['점수 카드','각 무늬의 10, J, Q, K, A는 한 장에 1점이에요. 총 20점 중 주공 팀이 공약한 점수를 모으면 승리합니다.']
];
let tipIndex = 0;
function turnTip(delta) {
  tipIndex = (tipIndex + delta + tips.length) % tips.length;
  $('tip-title').textContent = tips[tipIndex][0];
  $('tip-text').textContent = tips[tipIndex][1];
  $('tip-index').textContent = (tipIndex+1) + ' / ' + tips.length;
}
$('prev-tip').onclick = () => turnTip(-1);
$('next-tip').onclick = () => turnTip(1);
const invitation = new URL(location.href).searchParams.get('room');
async function openInvitedTable(code) {
  let visit;
  try { visit = JSON.parse(sessionStorage.getItem('mighty-public-visit')); } catch {}
  const slot = publicSlotFromCode(code);
  if (!slot || visit?.code !== code || !accountIdValid(visit.roomId)) return openForm('join',code);
  const controller = new AbortController();
  pendingConnect = controller;
  try {
    await (accountClient.identityReady ?? accountClient.ready);
    if (visit.account !== (accountClient.state.user?.id ?? null)) {
      pendingConnect = null;
      return openForm('join',code);
    }
    // Reclaim only the membership saved by this tab. An expired room or a
    // finished AI-only game must not reopen an empty table on page reload.
    await connectPublicWithDeadline(controller,() =>
      enterServerLobby(nickname,{slot,code},controller.signal,{initialRoomId:visit.roomId}));
  } catch (error) {
    if (error.status === 410) {
      try { sessionStorage.removeItem('mighty-public-visit'); } catch {}
      showAfterRoomExit('이전 테이블 연결이 끝났습니다. 원하는 테이블에 다시 입장해 주세요.');
    }
    else toast(error.message);
  } finally {
    if (pendingConnect === controller) pendingConnect = null;
    if (mode === 'lobby') refreshDirectory();
  }
}
if (invitation) void openInvitedTable(normalizeRoomCode(invitation));
refreshDirectory();
