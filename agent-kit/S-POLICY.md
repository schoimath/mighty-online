# v2 공약 함수

`selectContractAction(R, observations, situation)`은 한 좌석의 입찰, 바닥패 교환, 프렌드 지정을 결정한다. `R`과 카드 표기는 [모델 파일 규격](MODEL-GUIDE.md)을 따른다.

| `situation` | 선택지 | 반환 예 |
| --- | --- | --- |
| `bid` | `choices.bids`의 공약 중 하나. `choices.canPass`가 참이면 패스도 가능 | `{type:'bid', suit:'H', points:16}` 또는 `{type:'pass'}` |
| `discard` | 주공의 13장 중 서로 다른 3장. 공약을 바꾸면 `choices.contracts` 중 하나를 함께 지정 | `{cards:['S2','D3','C4'], contract:{suit:'S', points:18}}` |
| `friend` | `choices.friends` 중 한 항목 | `{kind:'card', card:'JK'}`, `{kind:'none'}`, 규칙이 허용하면 `{kind:'first'}` |

## 관측값

| `observations` 필드 | 내용 |
| --- | --- |
| `seat`, `firstSeat`, `dealNo` | 내 좌석, 그 배패의 첫 입찰자, 배패 번호 |
| `hand`, `counts`, `passed` | 현재 손패 및 좌석별 남은 장수와 패스 여부 |
| `bid`, `bidHistory` | 현재 공약과 시간 순서대로 기록한 입찰·패스. 각 입찰은 `{seat,suit,points}`, 패스는 `{seat,pass:true}`다. |
| `declarer`, `auctionContract`, `finalContract` | 주공 좌석, 낙찰 공약, 묻기 후 최종 공약. 아직 정해지지 않은 값은 `null`이다. |
| `knownKitty`, `discarded` | 입찰 때는 빈 배열이다. 묻기에서는 주공이 받은 바닥패 3장, 프렌드 지정에서는 바닥패와 실제 묻은 3장을 각각 볼 수 있다. |
| `choices` | 현재 단계의 합법 선택지 |

예를 들어 `{seat:2,suit:'H',points:16}`으로 낙찰된 주공이 묻기 때 스페이드 18로 바꾸었다면, 프렌드 지정 단계의 `auctionContract`는 하트 16이고 `finalContract`는 스페이드 18이다.
