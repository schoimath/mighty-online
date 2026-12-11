# v2 모델 대국 시뮬레이터

[개발 키트](https://schoimath.github.io/mighty-online/ai-kit/)를 풀고 Node.js 22 이상에서 실행한다. 아래 경로는 ZIP을 푼 뒤 `starter-v2.mjs`가 있는 폴더를 기준으로 한다.

## 호환성 검사

```sh
node agent-kit/check.mjs ./starter-v2.mjs 3 42
```

입출력을 검사한 뒤 시드 42부터 3개 배패의 다섯 자리를 돌아가며 총 15판을 돌린다. 합법수가 아닌 수를 반환하면 검사기가 오류를 보고한다.

## 자가대국

```sh
node agent-kit/match.mjs --self-play ./starter-v2.mjs 10 42
```

다섯 좌석에 같은 모델을 넣고 10판을 치른다. 각 판의 출력에는 배패 시드, 최종 공약, 여당 득점과 좌석별 승패·정산이 들어 있다.

## 같은 배패로 기준 모델과 비교

```sh
node agent-kit/benchmark.mjs ./starter-v2.mjs agent-kit/fixtures/match.json
```

예제 배패와 상대 구성을 고정한 채 후보 모델과 기준 모델을 각 좌석에 번갈아 넣는다. `boardCount`는 배패 수, `pairedComparisons`는 같은 배패와 자리에서 이뤄진 비교 횟수다. `meanChipDifference`는 후보 모델이 기준 모델보다 한 자리당 평균 몇 칩을 더 받았는지 나타낸다. 자신의 모델을 평가하려면 첫 번째 파일 경로를 바꾼다.

[모델 파일 규격](MODEL-GUIDE.md) · [공약 함수](S-POLICY.md) · [카드 함수](P-POLICY.md)
