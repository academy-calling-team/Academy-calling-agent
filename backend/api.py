import secrets
from typing import Literal
from fastapi import FastAPI, Header, Query, HTTPException, Depends, Request, Response
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from fastapi.middleware.cors import CORSMiddleware
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import select, text
from contracts import InquiryInput, EventInput, ResultInput, QUESTION_LABELS, REGIONS
from schema import academies
from service import Service

def create_app(engine,internal_key,service=None,worker=None,origins=None,with_auth=False,queue_client=None):
    if not internal_key: raise ValueError('Internal key must be configured')
    service=service or Service(engine)
    app=FastAPI(title='8조 백엔드 개발 API',version='0.4.0',
        description='공동 개발 API. 실제 발신과 재발신은 서버의 수신 번호 및 계정 정책을 따릅니다.')
    app.state.service=service
    @app.exception_handler(RequestValidationError)
    async def validation_error(request,error):
        # Default validation can echo submitted passwords/values. Return only field locations and reasons.
        return JSONResponse(status_code=422,content={'detail':[
            dict(loc=list(e['loc']),msg=e['msg'],type=e['type']) for e in error.errors()]})
    origins=origins or ['http://localhost:5173','http://127.0.0.1:5173']
    if '*' in origins: raise ValueError('Explicit CORS origins required')
    app.add_middleware(CORSMiddleware,allow_origins=origins,allow_methods=['GET','POST','PUT','PATCH','DELETE'],
        allow_headers=['Authorization','Content-Type','Idempotency-Key'])
    bearer=HTTPBearer(auto_error=False)
    def auth(credentials:HTTPAuthorizationCredentials|None=Depends(bearer)):
        if credentials is None: raise HTTPException(401,'Bearer token required')
        return credentials.credentials
    def internal(x_internal_key:str|None=Header(None)):
        if not x_internal_key or not secrets.compare_digest(x_internal_key,internal_key):
            raise HTTPException(401,'Invalid internal key')
    @app.get('/health')
    def health():
        try:
            with engine.connect() as c: c.execute(text('SELECT 1'))
        except Exception: raise HTTPException(503,'Database unavailable') from None
        return dict(status='ok',database='ok',mode='development_mock')
    @app.get('/version')
    def version():
        import os
        return dict(commit=os.environ.get('DEPLOY_COMMIT_SHA', 'untracked'))
    @app.get('/api/options')
    def options():
        return dict(question_codes=QUESTION_LABELS,regions=REGIONS,
            grade=[f'E{i}' for i in range(1,7)]+[f'M{i}' for i in range(1,4)]+[f'H{i}' for i in range(1,4)],
            subject=['KOR','ENG','MATH','SCI','SOC'],level=['HIGH','MID','LOW'])
    @app.get('/api/academies', openapi_extra={'security': [{}]})
    def list_academies(credentials:HTTPAuthorizationCredentials|None=Depends(bearer)):
        with engine.connect() as c:
            owner = None
            if credentials and service.real_test.retry_mode == 'trial':
                try:
                    owner = service.owner(c, credentials.credentials)
                except HTTPException as exc:
                    if exc.status_code != 401:
                        raise
            return [dict(academy_id=r['id'],name=r['name'],region=r['region'],is_mock=r['is_mock'],
                         **service.real_test.public(r, owner, service.policy.max_attempts))
                    for r in c.execute(select(academies)).mappings()]
    @app.post('/api/inquiries',status_code=201)
    def create(body:InquiryInput,token:str=Depends(auth),
               idempotency_key:str=Header(min_length=1,max_length=80)):
        return service.create(body,token,idempotency_key)
    @app.get('/api/inquiries')
    def list_owned(inquirer_id:str|None=None,limit:int=Query(50,ge=1,le=100),offset:int=Query(0,ge=0),
                   token:str=Depends(auth)):
        return service.list_owned(token,inquirer_id,limit,offset)
    @app.get('/api/inquiries/{inquiry_id}',
        description='본인 문의·결과 조회. questions[].question_label_kr는 한국어 질문 이름, '
                    'attempts[].status_label_kr와 outcome_label_kr는 한국어 통화 상태·결과 이름입니다. '
                    '기존 코드/ID는 유지하며, 알 수 없는 코드는 그대로 표시하고 outcome이 null이면 표시명도 null입니다.',
        responses={200:{'content':{'application/json':{'examples':{
            'korean_labels':{
                'summary':'한국어 표시명 예시(응답 일부)',
                'value':{
                    'questions':[
                        {'question_id':'example-shuttle','question_code':'shuttle','question_label_kr':'통학 차량'},
                        {'question_id':'example-vacancy','question_code':'vacancy','question_label_kr':'남은 자리'},
                        {'question_id':'example-level-test','question_code':'level_test','question_label_kr':'레벨 테스트'}],
                    'attempts':[{'call_id':'example-call','attempt_no':1,
                        'status':'finished','status_label_kr':'통화 종료',
                        'outcome':'answered','outcome_label_kr':'연결됨'}]
                }
            }}}}}})
    def get(inquiry_id:str,token:str=Depends(auth)):
        return service.get(inquiry_id,token)
    @app.post('/internal/calls/{call_id}/events',dependencies=[Depends(internal)])
    def event(call_id:str,body:EventInput): return service.event(call_id,body)
    @app.post('/internal/calls/{call_id}/result',dependencies=[Depends(internal)])
    def result(call_id:str,body:ResultInput): return service.result(call_id,body)
    if worker is not None:
        @app.post('/internal/mock/tick',dependencies=[Depends(internal)])
        def tick(): return service.tick(worker)
    if with_auth:
        from auth6 import AuthStore
        from contracts6 import (Credentials, RegistrationCredentials, CallbackReview, FallbackReview,
                                LoginNameAvailabilityRequest, LoginNameAvailabilityResponse)
        from signup_rate_limit import SignupAvailabilityLimiter
        from contracts import AcademySettingsInput, CorrectionInput
        from ops6 import Operations
        service.allow_legacy_tokens=False
        auth_store=AuthStore(service);app.state.auth_store=auth_store
        from academy_accounts import AcademyAccounts, AcademyProfileInput, AcademyProfileUpdate
        academy_accounts = AcademyAccounts(service)
        @app.get('/api/my-academy')
        def my_academy(token: str = Depends(auth)):
            return academy_accounts.get(token)
        @app.post('/api/my-academy', status_code=201)
        def register_academy(body: AcademyProfileInput, token: str = Depends(auth)):
            return academy_accounts.save(token, body, create=True)
        @app.put('/api/my-academy')
        def update_my_academy(body: AcademyProfileUpdate, token: str = Depends(auth)):
            return academy_accounts.save(token, body, create=False)
        ops=Operations(service,queue_client)
        def administrator(token:str=Depends(auth)):return auth_store.admin(token)
        from admin_management import AdminManagement, AcademyEdit, DeleteConfirmation
        management=AdminManagement(service)
        admin_tag=['관리자 · 학원·문의 관리']

        @app.get('/ops/academies',tags=admin_tag,summary='학원 목록·전화번호·현재 수정 버전 조회',
                 dependencies=[Depends(administrator)])
        def admin_academies(q:str=Query('',max_length=80),limit:int=Query(50,ge=1,le=100),offset:int=Query(0,ge=0)):
            return management.list_academies(q,limit,offset)

        @app.get('/ops/academies/{academy_id}',tags=admin_tag,summary='학원 수정 전 현재 정보 조회',
                 dependencies=[Depends(administrator)])
        def admin_academy(academy_id:str):return management.academy(academy_id)

        @app.patch('/ops/academies/{academy_id}',tags=admin_tag,summary='학원 정보 중 지정한 항목만 수정',
                   description='조회한 version과 수정할 항목만 전송합니다. 누락한 항목은 보존합니다. '
                               '실제 발신 허용·목업 여부·계정 권한은 변경하지 않습니다.')
        def edit_academy(academy_id:str,body:AcademyEdit,actor:str=Depends(administrator)):
            return management.edit_academy(academy_id,body,actor)

        @app.get('/ops/academies/{academy_id}/delete-preview',tags=admin_tag,summary='학원 삭제 가능 여부·연결 건수 확인',
                 dependencies=[Depends(administrator)])
        def academy_delete_preview(academy_id:str):return management.preview_delete('academy',academy_id)

        @app.delete('/ops/academies/{academy_id}',tags=admin_tag,summary='미리 확인한 학원 1개 삭제',
                    description='연결된 문의가 남아 있으면 삭제하지 않습니다. 회원 계정은 유지합니다.')
        def delete_academy(academy_id:str,body:DeleteConfirmation,actor:str=Depends(administrator)):
            return management.delete('academy',academy_id,body,actor)

        @app.get('/ops/inquiries',tags=admin_tag,summary='전체 문의 목록·학원별/학부모별 검색',
                 dependencies=[Depends(administrator)])
        def admin_inquiries(academy_id:str|None=None,inquirer_id:str|None=None,
                            status:Literal['queued','calling','retry_wait','completed','failed']|None=None,
                            limit:int=Query(50,ge=1,le=100),offset:int=Query(0,ge=0)):
            return management.list_inquiries(academy_id,inquirer_id,status,limit,offset)

        @app.get('/ops/inquiries/{inquiry_id}/delete-preview',tags=admin_tag,summary='문의 삭제 대상·답변·통화 기록 건수 확인',
                 dependencies=[Depends(administrator)])
        def inquiry_delete_preview(inquiry_id:str):return management.preview_delete('inquiry',inquiry_id)

        @app.delete('/ops/inquiries/{inquiry_id}',tags=admin_tag,summary='미리 확인한 문의 1개와 연결 DB 기록 삭제',
                    description='진행 중인 통화/전달 또는 녹음 참조가 있으면 거절합니다. '
                                '삭제 미리보기의 preview_token과 대상 ID를 입력합니다. 회원 계정은 유지합니다.')
        def delete_inquiry(inquiry_id:str,body:DeleteConfirmation,actor:str=Depends(administrator)):
            return management.delete('inquiry',inquiry_id,body,actor)
        signup_checks = SignupAvailabilityLimiter()

        @app.post('/auth/login-name-availability', response_model=LoginNameAvailabilityResponse,
                  summary='가입 전 아이디 사용 가능 여부 조회',
                  description='계정이나 세션을 생성하지 않습니다. 최종 중복 확인은 가입 요청에서 진행합니다.',
                  responses={429: {
                      'description': 'Too many availability checks',
                      'headers': {'Retry-After': {'schema': {'type': 'integer'}, 'description': 'Seconds before retry'}},
                  }})
        def login_name_availability(body: LoginNameAvailabilityRequest, request: Request, response: Response):
            # Use the ASGI peer; never parse caller-provided forwarding headers here.
            retry = signup_checks.retry_after(request.client.host if request.client else 'unknown')
            if retry is not None:
                raise HTTPException(429, 'Too many availability checks',
                                    headers={'Retry-After': str(retry), 'Cache-Control': 'no-store'})
            response.headers['Cache-Control'] = 'no-store'
            return LoginNameAvailabilityResponse(available=auth_store.login_name_available(body.login_name))

        @app.post('/auth/register',status_code=201)
        def register(body: RegistrationCredentials):
            return auth_store.register(body)
        @app.post('/auth/login')
        def login(body:Credentials):return auth_store.login(body)
        @app.post('/auth/logout')
        def logout(token:str=Depends(auth)):return auth_store.logout(token)
        @app.get('/auth/me')
        def me(token:str=Depends(auth)):return auth_store.identity(token)
        @app.get('/ready')
        def ready():
            state=ops.readiness()
            return JSONResponse(status_code=200 if state['ready'] else 503,content=state)
        @app.get('/ops/overview',dependencies=[Depends(administrator)])
        def overview():return ops.overview()
        @app.get('/ops/metrics',dependencies=[Depends(administrator)])
        def metrics(mode:Literal['all','real','mock']='all',academy_id:str|None=None):
            return ops.metrics(mode=mode,academy_id=academy_id)
        @app.get('/ops/reviews',dependencies=[Depends(administrator)])
        def reviews(limit:int=Query(50,ge=1,le=100),offset:int=Query(0,ge=0)):
            return ops.reviews(limit,offset)
        @app.post('/ops/inquiries/{inquiry_id}/callback')
        def callback_review(inquiry_id:str,body:CallbackReview,actor:str=Depends(administrator)):
            return service.review_callback(inquiry_id,body,actor)
        @app.post('/ops/inquiries/{inquiry_id}/fallback')
        def fallback_review(inquiry_id:str,body:FallbackReview,actor:str=Depends(administrator)):
            return service.review_fallback(inquiry_id,body,actor)
        @app.post('/ops/inquiries/{inquiry_id}/fallback/dry-run',dependencies=[Depends(administrator)])
        def fallback_dry_run(inquiry_id:str):return service.dry_run_fallback(inquiry_id)
        @app.post('/ops/calls/{call_id}/corrections')
        def correction(call_id:str,body:CorrectionInput,actor:str=Depends(administrator)):
            # The review author is authenticated; a submitted label cannot impersonate another actor.
            return service.correct_result(call_id,body.model_copy(update={'reviewer':actor}))
        @app.get('/api/calls/{call_id}/transcript',
                 description='학원 소유자 또는 운영자용 저장된 통화 전사 조회. 최종 결과 미반영(applied=false) 전사도 조회하며 일반 학부모/타 학원은 403 반환.')
        def call_transcript(call_id: str, token: str = Depends(auth)):
            return service.get_call_transcript(call_id, token)
        @app.get('/api/academies/{academy_id}/settings', dependencies=[Depends(administrator)])
        def get_academy_settings(academy_id: str):
            """운영 반 및 전화 응대 시간 조회 (임시로 admin 권한 사용 중)"""
            return service.get_academy_settings(academy_id)

        @app.put('/api/academies/{academy_id}/settings', dependencies=[Depends(administrator)])
        def update_academy_settings(academy_id: str, body: AcademySettingsInput):
            """HTML 시안 기반 운영 반 및 모집 상태 트랜잭션 업데이트"""
            return service.update_academy_settings(academy_id, body)
    return app
