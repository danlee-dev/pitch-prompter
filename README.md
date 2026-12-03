# pitch-prompter

말하는 위치를 따라가는 발표 프롬프터입니다. 폰이나 노트북 마이크로 들은 말을 대본과 맞춰, 지금 말하는 문장을 크게 띄우고 다음 문장을 아래에 보여 줍니다.

- 음성 인식: Soniox 실시간 (서버가 일회용 키를 발급)
- 위치 맞추기: 한글·영문 글자만 남겨 Smith-Waterman 정렬 (`lib/align.js`)
- 직접 넘기기: 화면 클릭, 스페이스, 방향키, PageUp/PageDown(발표용 클리커). Shift를 같이 누르면 장 단위
- 질의응답: 발표가 끝나면 들리는 질문에 Claude가 대본과 예상 질문 자료로 답을 띄움
- 대본: `lib/script.js`

## 실행

```
npm install
npm run dev
```

환경 변수 (`.env.local`): `PROMPTER_PASSCODE`, `SONIOX_API_KEY`, `ANTHROPIC_API_KEY`.
접속은 `/#k=<PROMPTER_PASSCODE>` 로 엽니다.

예상 질문 자료는 내부 메모라 저장소에 넣지 않았습니다. `lib/qa.private.md` 에 두면 질의응답이 함께 읽습니다.
