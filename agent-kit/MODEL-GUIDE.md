# 마이티 모델 파일 규격 v2

[개발 키트 ZIP과 예제 모델 받기](https://schoimath.github.io/mighty-online/ai-kit/)

모델은 브라우저에서 실행할 수 있는 ES 모듈 한 파일로 제출한다. 추론에 필요한 코드와 가중치를 함께 넣고, `export default`로 아래 속성을 갖춘 객체를 내보낸다.

| 속성 | 역할 |
| --- | --- |
| `id` | 영문 소문자로 시작하는 고유 ID. 소문자, 숫자, 밑줄로 최대 48자까지 쓸 수 있다. `random`은 게임이 사용하는 예약어다. |
| `label` | 게임에 표시할 모델 이름 |
| `description` | 모델의 전략을 소개하는 설명 |
| `selectContractAction(R, observations, situation)` | 공약, 묻기, 프렌드 지정 중 현재 단계의 결정을 반환하는 동기 함수 |
| `pickCardToPlay(R, observations)` | 현재 좌석이 낼 카드와 선언을 반환하는 동기 함수 |

## 게임이 제공하는 정보

`observations`는 이번 차례에 그 좌석이 볼 수 있는 손패와 공개 이력이다. 좌석은 0~4다. 카드 표기는 무늬 `S`, `H`, `D`, `C`에 숫자 또는 `J`, `Q`, `K`, `A`를 붙인다. 예를 들어 `H10`은 하트 10이고 `SA`는 스페이드 A다. 조커는 `JK`, 노기루다 공약의 무늬는 `N`이다.

두 함수의 `R`에는 `minBid`(최저 공약), `allowFirstFriend`(초구 프렌드 허용), `allowFirstJokerCall`(초구 조커콜 효력), `allowLastJoker`(막구 조커 효력), `doubleMisdeal`(딜미스 배수), `scoringVersion`(정산 규칙 버전)이 들어온다. 누적 딜미스가 있으면 `observations.misdealCount`로 횟수를 받는다.

## 예제로 시작하기

ZIP 루트의 `starter-v2.mjs`를 복사해 두 함수의 판단을 바꾼다. [공약 함수 규격](S-POLICY.md)과 [카드 함수 규격](P-POLICY.md)에서 입력과 반환값을 확인하고, [시뮬레이터](G-SIMULATOR.md)로 모델을 검사한다. 운영 등록을 요청할 때는 검증에 사용한 단일 모델 파일을 준비한다.
