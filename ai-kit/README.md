# 마이티 AI 개발 키트 v2

Node.js 22 이상에서 ZIP을 풀고 `package.json`이 있는 폴더로 이동하세요.
`starter-v2.mjs`를 복사해서 모델 이름과 두 정책 함수를 수정하면 됩니다.
변경 전 예제를 그대로 실행하려면 아래 명령을 차례로 입력하세요.

```sh
node agent-kit/check.mjs ./starter-v2.mjs 3 42
node agent-kit/match.mjs --self-play ./starter-v2.mjs 10 42
node agent-kit/benchmark.mjs ./starter-v2.mjs agent-kit/fixtures/match.json
```

첫 번째 명령은 모델을 다섯 자리에 앉혀 검증합니다. 두 번째 명령은 같은 모델끼리 열 판을 진행하고, 세 번째 명령은 기준 모델과 같은 배패에서 얻은 칩을 비교합니다. `agent-kit/fixtures/match.json`의 `models`에 자리별 모델 경로를 지정하면 `node agent-kit/match.mjs agent-kit/fixtures/match.json`으로 서로 다른 다섯 모델을 대국시킬 수 있습니다. 경로는 해당 JSON 파일이 있는 폴더를 기준으로 적습니다.

[모델 개발 안내](agent-kit/MODEL-GUIDE.md) · [공약 정책](agent-kit/S-POLICY.md) · [카드 정책](agent-kit/P-POLICY.md) · [대국 시뮬레이터](agent-kit/G-SIMULATOR.md) · [협력형 예제 모델](agent-kit/examples/cooperative-v2.mjs)
