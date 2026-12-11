# v2 카드 플레이 함수

`pickCardToPlay(R, observations)`는 자기 차례에 `observations.choices.plays`에서 한 항목 **전체**를 골라 반환한다. 같은 카드라도 선택한 무늬나 선언에 따라 다른 수다.

| 선택한 항목 예 | 의미 |
| --- | --- |
| `{card:'C3'}` | 클로버 3을 일반 카드로 낸다. |
| `{card:'C3', jokerCall:true}` | 클로버 3이 조커콜 카드인 판에서 조커콜을 선언한다. |
| `{card:'JK', suit:'H'}` | 조커로 선공하고 하트를 지정한다. |

## 관측값

| `observations` 필드 | 내용 |
| --- | --- |
| `seat`, `hand` | 내 좌석과 현재 손에 남은 패 |
| `knownKitty`, `discarded` | 바닥에서 받은 패와 묻은 패. 주공 이외의 모든 자리에는 빈 배열이 전달된다. |
| `bidHistory`, `contract` | 누가 무엇을 불렀는지 순서대로 기록한 입찰·패스, 주공 좌석이 포함된 최종 공약 `{seat,suit,points}` |
| `call`, `friendReveal` | 공개된 프렌드 지정과 공개 시점. 아직 밝혀지지 않았으면 `friendReveal`은 `null`이다. |
| `playedTricks` | 끝난 트릭의 목록. 각 트릭에 승자 `winner`와 낸 순서대로 정렬된 `cards`가 있다. |
| `trick` | 이번 트릭에서 먼저 낸 카드들. 첫 번째로 낼 차례면 빈 배열이다. |
| `choices.plays` | 현재 합법인 카드와 선언의 조합 |

기보의 각 수에는 `seat`와 `card`가 있다. 조커 지정 무늬와 조커콜을 사용했으면 `suit`, `jokerCall`도 기록된다. 프렌드 카드가 나오면 공개 사건은 `{kind:'card',trickNo,playIndex,playedBy}`다. 초구 프렌드는 `{kind:'first',trickNo:1,winner}`, 노프렌드는 `{kind:'none'}`이다. 트릭 번호는 1부터, 트릭 안의 순서는 0부터 센다.

[모델 파일 규격과 테이블 규칙](MODEL-GUIDE.md) · [공약 함수 규격](S-POLICY.md)
