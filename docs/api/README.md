# API와 파트 연결 · 개발본 0.4.0

[관리자 API에서 학원 정보 수정·학원/문의 삭제](admin_management.md): 관리자 인증, 삭제 미리보기·확인, DB 권한 준비와 사용 순서.

전체 필드·제약은 [백엔드 OpenAPI](openapi.json), [결과 JSON Schema](result_json_schema.json)를 따른다. [워커 OpenAPI](worker_openapi.json)는 백엔드 시험 워커의 접수·조회 경로를 설명하며, 요청 상세 구조는 아래와 음성팀 모델을 함께 대조해야 한다.

[질문별 위치·시간 문맥과 DB 적용 순서](question_locations.md), [실제 공유 음성 워커 요청 Schema](call_request_json_schema.json).

[음성 결과 계약 1차 확장·검증·호환·후속 분담](voice_result_additions.md), [전체 결과 요청 예시](examples/voice_result_examples.json).

[프론트 전달용 조회 응답 예시](frontend_result_response_example.md), [PR58/PR61 병합·DB 적용 순서](../collaboration/voice_result_merge_deploy.md).

## 프론트 → 백엔드

| API | 역할 | 인증 |
|---|---|---|
| POST /auth/register, /auth/login | 개발 계정 생성·로그인 | 없음 |
| POST /auth/login-name-availability | 가입 전 아이디 사용 가능 여부 조회 | 없음 |
| GET /auth/me, POST /auth/logout | 본인 정보·세션 폐기 | Bearer |
| GET /api/options, /api/academies | 입력 선택값·학원 목록 | 없음 |
| POST /api/inquiries | 문의 접수 | Bearer + Idempotency-Key |
| GET /api/inquiries | 본인 문의 목록 | Bearer |
| GET /api/inquiries/{inquiry_id} | 본인 문의·결과 조회 | Bearer |

학생 조건은 학년 E1~E6/M1~M3/H1~H3, 과목 KOR/ENG/MATH/SCI/SOC, 수준 HIGH/MID/LOW 및 /api/options의 지역값을 사용한다. 질문은 중복 없이 1~6개다. 상담 수락·가능 시간은 고정 확인 항목이다.

| 질문 코드 | 의미 |
|---|---|
| shuttle / pickup | 등원 차량 / 하원 차량 |
| level_fit / vacancy | 수준에 맞는 반 / 남은 자리 |
| level_test / class_time | 레벨 테스트 / 수업 요일·시간 |

### 한국어표기 매핑작업 · 2026-11-03

`GET /api/inquiries/{inquiry_id}`의 표시 전용 필드를 추가했다. 프론트는 질문 제목·태그에
`questions[].question_label_kr`, 통화 기록에 `attempts[].status_label_kr`와
`attempts[].outcome_label_kr`를 사용한다. `_kr`가 없는 `question_label`은 추가하지 않는다.
서버 반영 후 사용 가능하며 API 식별·분기·음성 워커 요청에는 기존 코드와 ID를 계속 사용한다.
문의 목록 `/api/inquiries`는 기존 요약 응답을 유지하며, 질문 태그는 현재처럼 상세 조회의
`questions`를 사용할 수 있다. `answers`의 코드·답변 내용도 유지한다.

```json
{
  "questions": [
    {"question_id":"example-shuttle","question_code":"shuttle","question_label_kr":"등원 차량"}
  ],
  "attempts": [
    {"call_id":"example-call","attempt_no":1,"status":"finished","status_label_kr":"통화 종료",
     "outcome":"answered","outcome_label_kr":"연결됨"}
  ]
}
```

위 예시는 전체 응답 중 추가 필드에 해당하는 부분이다. 질문 표기는 `/api/options`의 기존
`question_codes`와 동일하다. 통화 상태 표기는 reserved=발신 대기, delivery_unknown=요청 전달 확인 중,
accepted=발신 요청 접수, initiated=발신 시작, ringing=호출 중, answered=통화 중,
ended=통화 종료·결과 대기, finished=통화 종료, timeout=시간 초과다.
통화 결과는 answered=연결됨, no_answer=부재중, busy=통화 중, rejected=수신 거절,
machine=자동 응답, invalid_number=전화번호 오류다. answered는 모든 질문에 답변했다는 의미가 아니다.
아직 결과가 없으면 `outcome`과 `outcome_label_kr` 모두 null이다. 알 수 없는 코드의 표시명은
원래 코드로 대체한다. DB 컬럼 추가·마이그레이션은 없으며 표시명은 조회할 때 계산한다.

문의 예시(자리표시는 API가 반환한 실제 ID로 바꾼다):

```json
{
  "inquirer_id": "<auth/me의 inquirer_id>",
  "academy_id": "<선택한 academy_id>",
  "student": {"grade":"M2","subject":"MATH","level":"MID","region":"대구 북구 침산동"},
  "question_codes": ["shuttle","vacancy","class_time"]
}
```

동일 제출의 응답 유실은 같은 Idempotency-Key와 같은 본문으로 재전송한다. 같은 키·다른 본문은 409다. 새로운 문의는 새 키를 사용한다. 요청 사용자 ID는 로그인 본인과 일치해야 하며 타인 문의는 조회할 수 없다.

## 백엔드 ↔ 음성 워커

### 재시도 간격 · 2026-10-31

일반 재시도 정책은 최초 발신을 포함해 총 4회다. 부재중·통화중·자동응답·수신 거절에서, 1차 실패 후 5분→2차 실패 후 10분→3차 실패 후 30분을 기다린 뒤 다음 시도를 예약한다. 각 간격은 직전 실패 처리 시각 기준이며 실제 발신은 학원 운영시간·동시성·cooldown 조건을 추가로 만족해야 한다. 명시된 재통화 예약 시각은 이 기본 간격보다 우선한다.

거절 버튼은 오조작일 수 있으므로 ClawOps의 rejected/수신자 종료만으로 permanent 거절로 확정하지 않는다. 별도 결과에서 명시적인 rejection_reason=permanent가 오면 재시도를 중단하며, 앞선 거절 이벤트가 예약한 재시도도 최신 통화인 경우 취소한다. 거절 재시도 소진은 rejected 실패로 남겨 기존 폴백 제외 처리를 유지한다. 실제 새 폴백 기능은 별도 후속 작업이다.

지정 실제 통화 시험은 기존 총 1회 제한을 유지한다. 이번 변경으로 시험의 자동 재발신이 활성화되지는 않는다. 횟수 소진 후의 기존 실패 처리는 유지하며 새로운 폴백 동작은 후속 작업에서 정한다. DB/API 필드 변경은 없다.

inquiry_id는 문의, question_id는 개별 질문, call_id는 통화 시도, result_id는 결과의 식별자다. 동일 요청 재전송은 같은 call_id를 유지하고, 다시 거는 통화는 새 call_id와 증가한 attempt_no를 사용한다.

| 방향 | API | 응답 |
|---|---|---|
| 백엔드 → 워커 | POST /internal/calls | 영속 접수 후 202, 같은 call_id와 accepted=true |
| 백엔드 → 워커 | GET /internal/calls/{call_id} | 접수됨 200 / 없음 404 |
| 워커 → 백엔드 | POST /internal/calls/{call_id}/events | 정상 수신 200 |
| 워커 → 백엔드 | POST /internal/calls/{call_id}/result | 정상 수신 200 |

내부 요청은 X-Internal-Key를 사용한다. 백엔드 루트 .env의 INTERNAL_API_KEY와 음성 voice/.env의 INTERNAL_KEY는 같은 값으로 설정한다. 내부키·제공업체 비밀키를 프론트에 전달하지 않는다. 외부 워커 URL은 백엔드 어댑터에서 HTTPS를 요구한다.

발신 요청은 call_id, inquiry_id, attempt_no, to, academy_name, student, questions[{question_id,question_code}], fixed_checks, disclosure_text, policy{max_reask,max_seconds,is_retry}, is_mock 필드를 담는다. 일반 학원은 is_mock=true를 유지한다. 실통화 시험은 지정 학원·번호·계정·서버 활성화를 모두 확인한 뒤 is_mock=false로 동일 계약을 사용하며, 최대 1회만 시도한다. [실통화 시험 절차](../collaboration/실통화_시험.md)를 따른다.

학원 목록과 문의 상세의 academy에는 is_test, can_submit, max_attempts, notice를 추가한다. 실제 번호·시험 계정 ID·키는 공개 응답에 포함하지 않는다. can_submit은 서버 준비 상태이며 최종 계정 권한은 문의 접수와 워커 전달 시 다시 검사한다.

진행 이벤트는 event_id, type, timezone을 포함한 occurred_at을 사용한다. 지원 type은 initiated/ringing/answered/completed/no_answer/busy/rejected/machine/invalid_number/barge_in이다. 종료 이벤트만으로 답변을 만들지 않고 결과를 기다린다.

## 결과 해석과 오류

- 요청한 질문마다 같은 question_id·question_code의 답변 행을 포함한다.
- answered=true인 이진 질문은 yes_no=true/false, reason=null, 비어 있지 않은 detail을 사용한다.
- class_time은 yes_no=null이며 detail에 시간을 적는다.
- 미확인은 answered=false, yes_no=null, reason=unknown/refused/not_asked로 구분한다. unresolved는 미확인 question_id 목록과 일치해야 한다.
- 비연결 통화에는 대화·고지·상담·지연 값을 만들어 넣지 않는다. 재통화 요청의 시간이 불명확하면 callback_requested=true, callback_at=null로 전달해 검토를 기다린다.
- 같은 결과 ID·같은 본문은 중복 처리한다. 본문 충돌은 409, 요청 질문 불일치 등은 422다.
- queued/calling/retry_wait/completed/failed를 표시한다. completed는 모든 질문의 답 확보나 상담 예약 확정을 뜻하지 않는다. result=null은 아직 결과가 없는 상태다.
- 공개 조회에는 원문 전사·녹음 URL·내부 결과 ID를 반환하지 않는다. 상담 가능 시간은 예약 확정이 아니며 dry-run 안내도 실제 문자 발송이 아니다.
- 401은 재로그인, 403은 권한 확인, 404는 조회 대상 확인, 409는 충돌 확인, 422는 입력 확인이 필요하다. 네트워크 오류 시 문의 POST의 키·본문을 유지한다.

## 연결 전 해결할 사항

| 항목 | 현재 상태·필요 조치 |
|---|---|
| 목업 목적지 | 백엔드 seed의 phone=None 보존. 현재 음성 워커는 422로 거절하며 백엔드는 검토 필요 상태로 전송 중단. 목업 null 허용은 아직 상대 코드에 미반영 |
| 실행기 | --worker-url로 음성팀 HTTP 목업 선택 가능. --simulate-results 동시 사용 금지. 실제 로컬 실행기와 워커 왕복 확인 |
| 충돌 처리 | 4xx는 확정 거절, 429/5xx는 일시 실패. GET 재확인은 네트워크 응답 유실에 한정. 거절/비정상 응답은 자동 전송 중단·검토 필요 |
| 접근·실패 | 서로 다른 PC의 localhost는 연결되지 않음. 주소·HTTPS 및 결과 재전송/timeout/늦은 결과 기준 합의 필요 |
| 질문 범위 | 수강료·교재비는 음성 시험 대본에만 있고 양쪽 실행 코드에는 없음. 추가 시 질문·금액 답변 계약을 공동 변경 |

음성 목업의 고정 답변과 latency=null·duration_sec=0은 합성 값이며 실측이 아니다. 실제 발신은 ClawOps 실통화 워커가 통화 ID를 저장하고 상태를 조회한 뒤 공통 이벤트·결과 계약으로 백엔드에 전달한다. 외부 제공업체 웹훅은 사용하지 않는다. 지정 계정·허용 번호·서버 활성화와 실제 시험 1회 제한은 유지한다. 제거한 과거 오프라인 변환 예제의 이력 테이블은 기존 DB와 기록 호환을 위해 보존하며, 현재 워커의 저장 경로와 구분한다. [운영 기준](../음성_엔진_운영기준.md), [실통화 워커](../../voice/call_worker/README.md) 참고.

## 로컬 개선 후보의 결과 대기 기준 · 2026-10-13

기한은 통화 예약 시점부터 600초(개발값)이다. 종료 후 600초로 변경하지 않았다.
결과 수신 자체에서도 기한을 확인한다. 기한이 지난 신규 유효 결과는 저장하며 applied=false를 반환한다.
스케줄러 실행 전에도 진행 중 통화는 timeout/실패로 처리한다. 이미 부재중 이벤트로 예약된 재시도는 늦은 보고가 취소하지 않는다.
이미 저장된 동일 결과는 기존 duplicate/applied 응답을 유지한다. ID·본문 충돌, 질문 불일치와 잘못된 형식은 계속 409/422로 거절한다.
늦은 보고의 과거 callback_at은 감사용으로 보존할 수 있지만 재통화 일정을 변경하지 않는다.
완성된 result 한 건과 동일 ID·본문 재전송을 수신한다. 제공업체 분석 완료 판단·워커 재시작 송신 정책은 백엔드가 대신 실행하지 않는다.
수강료·교재비는 질문 코드에 추가하지 않았다. 실제 운영 대기 시간은 실통화·분석 지연을 측정한 후 확정한다.

### 가입 동의와 운영 지표

- `POST /auth/register`에는 `terms_agreed: true`와 `overseas_transfer_agreed: true`가 각각 필요합니다. 기존 계정의 `legacy_migrated` 상태에는 실제 동의 시각이 없습니다.
- 음성팀은 연결된 통화 결과에 선택 필드 `overseas_transfer_consent`를 보낼 수 있습니다. 값은 `granted`(명시 동의), `refused`(거부), `unconfirmed`(확인 불가)입니다. 동의 확인 흐름을 실행한 경우 그 결과를 제공하고, 거부 또는 미확인일 때는 문의 답변·대화록·녹음 주소 없이 보내야 합니다. 필드가 없는 기존 워커 결과도 처리합니다.
- 관리자 `GET /ops/metrics`의 `calls.by_attempt`는 발신 회차별 종료 시도 수와 연결 수를 사용합니다. `questions.by_status.time_answered`는 수업 시간 답변을 집계합니다.

### 가입 전 아이디 사용 가능 여부

- `POST /auth/login-name-availability`에 JSON `{"login_name":"demo_parent"}`만 전송한다. 비밀번호나 토큰은 보내지 않는다. 아이디 형식은 가입과 같으며 잘못된 입력은 `422`다.
- `200 {"available":true}`는 현재 미사용, `200 {"available":false}`는 이미 등록됨을 뜻한다. 잠긴 계정의 이름도 재사용할 수 없다. 계정 또는 세션을 만들거나 예약하지 않는다. 실제 가입 충돌은 기존 `409`를 처리한다.
- 유효한 입력에서만 호출하고, 프론트는 입력이 바뀌면 이전 응답을 무시한다. 조회가 실패해도 가입 버튼을 막지 말고 가입 API에서 최종 확인한다. 공동 서버는 기존 API 기본 주소의 `/shared` 경로를 따르며 프론트 중계/UI 연결은 별도다.
- 반복 조회는 프로세스별 60초 동안 ASGI에서 확인되는 요청 출처당 30회, 전체 120회로 제한한다. 신뢰되지 않은 전달 헤더를 애플리케이션에서 해석하지 않으므로 같은 프록시 뒤에서는 한도를 공유할 수 있다. 제한 응답 `429`에서 `Retry-After`(초)를 따른다. 이는 대량 조회를 줄이기 위한 기본 보호이며, 다중 인스턴스 환경의 공통 한도는 별도 프록시/공유 저장소에서 관리해야 한다.
