# 국외 이전 고지 다시 쓰기 (12/7)

- 날짜: 2026-12-07
- 작성자: 김규림
- 사용한 도구: Claude (Claude Code)
- 목적: 11/2 초안 뒤 판정 구조가 바뀌어(계층 판정, 워커가 OpenAI·Gemini API 직접 호출) `docs/개인정보_국외이전_고지.md`의 받는 자와 보유 기간을 다시 쓴다. PR #83(찬원)이 동의 수집은 넣었지만 화면 안내에 받는 자·국가·보유 기간이 없다

## 프롬프트

```
1, 2, 3 진행해줘
(2: 국외 이전 고지 — OpenAI·Gemini API 결제 등급의 보유 기간과 학습 이용 조건을 공식 문서에서 찾아 표 다시 쓰기)
```

## 결과를 어떻게 썼는지

- Claude가 OpenAI(developers.openai.com your-data·data-residency, enterprise-privacy, 처리방침)와 Google(aistudio.google.com terms·logs-policy·zdr, 처리방침) 공식 문서를 12/7에 읽고 조건을 옮겼다. 문서 주소를 근거로 함께 적었다
- ClawOps 통화 요약(Anthropic) 행을 뺐다. 쓰지 않는 기능이다
- 워커 코드에서 호출 방식을 확인했다: OpenAI는 `/v1/chat/completions`(저장 옵션 없음), Gemini는 `generateContent`
- 문서에서 찾지 못한 것은 `[확인 필요]`로 남겼다: ClawOps 통화 뒤 전사 엔진과 처리 국가, GPT-Live 녹음 저장 여부, OpenAI API 계약 법인, Gemini 키의 결제 등급과 로그 보관 기간 설정
- Gemini 무료 등급은 입력을 제품 개선에 쓰고 사람이 검토할 수 있어, 실제 학원 통화에는 유료 등급 키만 쓴다고 적었다
- 법률 검토를 받은 문구는 아니다
- 12/8 보완: OpenAI API 계약 법인(강유준 확인, Services Agreement 2026-01-01 시행)과 Gemini 판정용 키 프로젝트(Tier 1, 개발자 로그 7일로 설정, 김규림 AI Studio 확인)를 반영해 대괄호를 지웠다. 남은 확인: ClawOps 통화 뒤 전사 엔진, GPT-Live 녹음 저장(store)·학습 설정, Google 유료 등급 계약 법인
- 12/8 추가: 판정용 Gemini 키 결제 계정 주소가 한국이라 Google 공식 법인 표(cloud.google.com/terms/google-entity, Gemini API Paid Services 행) 기준 계약 법인을 Google Cloud Korea LLC로 고쳤다(강유준 지적, Claude가 표를 브라우저로 열어 확인)
