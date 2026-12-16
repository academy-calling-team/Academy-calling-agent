# 학원 문의 대행 보이스 에이전트

학부모가 고른 문의 항목으로 AI가 학원에 전화하고, 받은 답을 문의자별로 저장하는 시스템.

2026-2 종합설계프로젝트1 산학협력 8조 (㈜팔랑크스시스템즈)

## 팀

| 이름 | 파트 |
|------|------|
| 박찬원 (팀장) | 백엔드 |
| 유종민 | 백엔드 |
| 강유준 | 음성 AI |
| 김규림 | 음성 AI |
| 딩옌 | 프론트엔드 |

멘토: 이재현 이사 (팔랑크스시스템즈) / 지도교수: 김재수 교수

## 폴더 구조

```
backend/       FastAPI 서버, 발신 큐, 결과 저장 (MySQL)
voice/         ClawOps 음성 워커, 질문 문장 생성, 결과 추출
frontend/      문의 입력, 결과 조회 화면 (React)
infra/         공동 서버 배포와 운영 설정
docs/          설계 문서, API 명세, 데이터 명세, 테스트 기준
experiments/   음성 플랫폼 응답 지연 측정 기록과 분석 스크립트
deliverables/  논문, 발표 자료, 보고서
meetings/      주차별 회의록
prompts/       생성형 AI 사용 기록 (과목 요건)
```

## 작업 규칙

- `main`에 바로 올리지 않고 브랜치를 만들어 PR로 합침
- 브랜치 이름은 `파트/작업` 형식: `voice/stt-compare`, `backend/inquiry-api`, `frontend/result-page`, `docs/api-spec`
- 커밋 메시지는 `[파트] 한 일` 형식: `[voice] ClawOps 통화 결과 처리`
- API 키와 비밀번호는 `.env`에만 두고 절대 커밋하지 않음 (`.env.example`에 항목 이름만 적기)
- 통화 녹음 파일은 올리지 않음. 필요하면 노션이나 드라이브 링크로
- 생성형 AI를 쓴 작업은 `prompts/`에 기록

## 문서

정리된 문서는 노션 "종프 8조 홈"에 있고, 확정된 버전은 `docs/`에도 올림.

## 백엔드·프론트엔드 연동

PC 화면의 문의 접수부터 AI 통화, 결과 표시까지 공동 API로 연결되어 있습니다. 기본 설정에서는 목업 워커가 가짜 결과를 보내고 실제 전화는 걸지 않습니다. 실제 발신은 허용한 번호와 조건을 모두 갖췄을 때만 합니다.

- [프론트 실행](frontend/README.md)
- [공동 주소·개인 시험 환경](docs/collaboration/README.md)
- [ClawOps 운영 기준과 과거 비교 자료](docs/음성_엔진_운영기준.md)
- [실제 통화 워커](voice/call_worker/README.md)
- [서버 운영·배포](docs/collaboration/서버_운영과_배포.md)

## 결과물

한국정보기술학회 2026 추계종합학술대회 대학생논문경진대회 우수논문상 은상 수상

- [논문·발표 자료·발표 영상·보고서](deliverables/README.md)
- [주차별 회의록](meetings/README.md)
- [응답 지연 측정](experiments/latency/README.md)
- [국외 이전 고지](docs/개인정보_국외이전_고지.md)
- [생성형 AI 사용 기록](prompts/README.md)
