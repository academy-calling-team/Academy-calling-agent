"""Account isolation, profile transactions and compatibility for academy registration."""
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4
import os
from pathlib import Path

import pytest
from sqlalchemy import select

from schema import academies, academy_profiles
from test_portable_smoke import portable


PROFILE = dict(name='시험 학원', phone='053-123-4567', region='대구 북구 침산동',
               address='시험 주소', classes=[dict(grade_code='M2', subject_code='MATH')],
               call_hours=[dict(day_of_week=0, start_time='14:00', end_time='18:00')])


@pytest.fixture(params=['sqlite', 'mysql'])
def academy_env(request, portable):
    if request.param == 'sqlite':
        yield portable
        return
    if not os.getenv('TEST_MYSQL_HOST'):
        pytest.skip('Disposable MySQL is configured in CI')
    from api import create_app
    from fastapi.testclient import TestClient
    from local_runtime import test_engine
    from service import Service
    engine = test_engine()
    service = Service(engine, allow_legacy_tokens=False)
    service.initialize()
    client = TestClient(create_app(engine, 'synthetic-test-key', service, with_auth=True))
    yield engine, service, client
    client.close()
    engine.dispose()


def account(client, name, account_type='academy'):
    name = name + '_' + uuid4().hex[:6]
    credentials = dict(login_name=name, password='Synthetic_Test_Pass123!')
    response = client.post('/auth/register', json={
        **credentials, 'terms_agreed': True,'overseas_transfer_agreed': True, 'account_type': account_type})
    assert response.status_code == 201, response.text
    token = client.post('/auth/login', json=credentials).json()['access_token']
    return {'Authorization': 'Bearer ' + token}


def test_registration_edit_and_session_identity(academy_env):
    engine, _, client = academy_env
    auth = account(client, 'academy_owner')
    me = client.get('/auth/me', headers=auth).json()
    assert (me['role'], me['account_type'], me['academy_id']) == ('member', 'academy', None)
    assert client.get('/api/my-academy', headers=auth).status_code == 404
    created = client.post('/api/my-academy', headers=auth, json=PROFILE)
    assert created.status_code == 201, created.text
    body = created.json()
    assert body['version'] == 1 and body['address'] == PROFILE['address']
    assert client.get('/auth/me', headers=auth).json()['academy_id'] == body['academy_id']
    assert client.post('/api/my-academy', headers=auth, json=PROFILE).status_code == 409
    assert client.put('/api/my-academy', headers=auth, json={**PROFILE, 'name': '수정 학원', 'version': 1}).status_code == 200
    assert client.put('/api/my-academy', headers=auth, json={**PROFILE, 'version': 1}).status_code == 409
    saved = client.get('/api/my-academy', headers=auth).json()
    assert saved['name'] == '수정 학원' and saved['version'] == 2
    with engine.connect() as connection:
        assert connection.execute(select(academies.c.is_mock).where(academies.c.id == body['academy_id'])).scalar() is False


def test_ownership_and_privilege_boundaries(academy_env):
    _, _, client = academy_env
    owner = account(client, 'academy_one')
    other = account(client, 'academy_two')
    parent = account(client, 'parent_one', 'parent')
    assert client.get('/api/my-academy').status_code == 401
    assert client.post('/api/my-academy', headers=parent, json=PROFILE).status_code == 403
    assert client.post('/api/my-academy', headers=owner, json=PROFILE).status_code == 201
    assert client.get('/api/my-academy', headers=other).status_code == 404
    assert client.put('/api/my-academy', headers=other, json={**PROFILE, 'version': 1}).status_code == 404
    assert client.post('/api/my-academy', headers=other, json={**PROFILE, 'owner_id': 'someone'}).status_code == 422
    assert client.put('/api/academies/demo-academy/settings', headers=owner,
                      json={'classes': [], 'call_hours': []}).status_code == 403
    assert client.post('/auth/register', json=dict(login_name='bad_' + uuid4().hex[:10], password='Synthetic_Test_Pass123!',
                       terms_agreed=True,overseas_transfer_agreed=True, account_type='admin')).status_code == 422
    credentials = dict(login_name='legacy_' + uuid4().hex[:10], password='Synthetic_Test_Pass123!')
    assert client.post('/auth/register', json={**credentials, 'terms_agreed': True, 'overseas_transfer_agreed': True}).json()['account_type'] == 'parent'


def test_allowlisted_real_academy_accepts_different_parents_and_covers_midnight(portable):
    from datetime import datetime, timezone
    from zoneinfo import ZoneInfo
    from real_test import RealTestPolicy
    from schema import academy_call_hours
    from service import academy_windows, within_hours

    engine, service, client = portable
    service.real_test = RealTestPolicy(enabled=True, mode='allowlist', allowed_to='010-0000-0001,+821000000003')
    owner = account(client, 'live_academy')
    profile = {**PROFILE, 'phone': '01000000001', 'call_hours': [], 'always_open': True}
    response = client.post('/api/my-academy', headers=owner, json=profile)
    assert response.status_code == 201, response.text
    academy = response.json()
    assert academy['always_open'] and academy['can_submit'] and not academy['is_test']
    aid = academy['academy_id']
    with engine.connect() as c:
        row = c.execute(select(academies).where(academies.c.id == aid)).mappings().one()
        hours = c.execute(select(academy_call_hours).where(academy_call_hours.c.academy_id == aid)).mappings().all()
        windows = academy_windows(row, hours)
    for day in range(5, 12):
        for hour, minute, second in [(0, 0, 0), (23, 59, 59)]:
            now = datetime(2026, 10, day, hour, minute, second, tzinfo=ZoneInfo('Asia/Seoul'))
            assert within_hours(now, windows)
    service.clock = lambda: datetime(2026, 10, 4, 15, tzinfo=timezone.utc)
    for index in range(2):
        parent = account(client, 'live_parent', 'parent')
        identity = client.get('/auth/me', headers=parent).json()
        inquiry = dict(inquirer_id=identity['inquirer_id'], academy_id=aid, question_codes=['vacancy'],
                       student=dict(grade='M2', subject='MATH', level='MID', region=PROFILE['region']))
        assert client.post('/api/inquiries', json=inquiry, headers={**parent, 'Idempotency-Key': str(index)}).status_code == 201
    ids = service.reserve()
    assert ids
    from schema import calls
    with engine.connect() as c:
        dispatch = c.execute(select(calls.c.dispatch_payload).where(calls.c.id == ids[0])).scalar_one()
    assert dispatch['to'] == '+821000000001' and service.authorize_real_dispatch(dispatch)
    unrelated = account(client, 'academy_not_allowed')
    blocked = client.post('/api/my-academy', headers=unrelated, json={**profile, 'phone': '010-0000-0002'})
    assert blocked.status_code == 201 and blocked.json()['can_submit'] is False
    assert '발신 불가' in blocked.json()['notice']
    inquiry['academy_id'] = blocked.json()['academy_id']
    assert client.post('/api/inquiries', json=inquiry, headers={**parent, 'Idempotency-Key': 'blocked'}).status_code == 409
    assert client.get('/api/my-academy', headers=owner).json()['always_open'] is True
    # Even a different allowed number cannot be substituted into an already-reserved call.
    edited = client.put('/api/my-academy', headers=owner, json={**profile, 'phone': '010-0000-0003', 'version': 1})
    assert edited.status_code == 200 and edited.json()['can_submit']
    assert not service.authorize_real_dispatch(dispatch)


@pytest.mark.parametrize('patch', [
    {'name': ' '}, {'phone': 'abc'}, {'region': '없는 지역'}, {'call_hours': []},
    {'classes': PROFILE['classes'] * 2},
    {'call_hours': [dict(day_of_week=0, start_time='18:00', end_time='14:00')]},
    {'call_hours': PROFILE['call_hours'] * 2},
])
def test_invalid_profile_does_not_create_partial_records(academy_env, patch):
    engine, _, client = academy_env
    auth = account(client, 'invalid_academy')
    assert client.post('/api/my-academy', headers=auth, json={**PROFILE, **patch}).status_code == 422
    with engine.connect() as connection:
        owner = client.get('/auth/me', headers=auth).json()['inquirer_id']
        assert connection.execute(select(academy_profiles).where(academy_profiles.c.owner_id == owner)).first() is None


def test_competing_registration_creates_one_academy(academy_env):
    engine, _, client = academy_env
    auth = account(client, 'concurrent_academy')
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: client.post('/api/my-academy', headers=auth, json=PROFILE), range(2)))
    assert sorted(response.status_code for response in responses) == [201, 409]
    with engine.connect() as connection:
        owner = client.get('/auth/me', headers=auth).json()['inquirer_id']
        assert len(connection.execute(select(academy_profiles).where(academy_profiles.c.owner_id == owner)).all()) == 1


def test_registration_rolls_back_when_settings_storage_fails(academy_env, monkeypatch):
    engine, service, client = academy_env
    auth = account(client, 'rollback_academy')
    name = 'rollback_' + uuid4().hex[:12]
    original = service.write_academy_settings

    def interrupted(connection, academy_id, body):
        original(connection, academy_id, body)
        raise RuntimeError('simulated storage failure')

    monkeypatch.setattr(service, 'write_academy_settings', interrupted)
    with pytest.raises(RuntimeError, match='simulated storage failure'):
        client.post('/api/my-academy', headers=auth, json={**PROFILE, 'name': name})
    assert client.get('/api/my-academy', headers=auth).status_code == 404
    with engine.connect() as connection:
        assert connection.execute(select(academies.c.id).where(academies.c.name == name)).first() is None


def test_concurrent_mysql_updates_keep_one_version(academy_env):
    engine, _, client = academy_env
    if engine.dialect.name != 'mysql':
        pytest.skip('MySQL row-lock test')
    auth = account(client, 'version_academy')
    assert client.post('/api/my-academy', headers=auth, json=PROFILE).status_code == 201
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda number: client.put('/api/my-academy', headers=auth,
            json={**PROFILE, 'name': '학원 ' + str(number), 'version': 1}), range(2)))
    assert sorted(response.status_code for response in responses) == [200, 409]
    assert client.get('/api/my-academy', headers=auth).json()['version'] == 2


def test_mysql_migration_preserves_existing_accounts_and_repeats():
    if not os.getenv('TEST_MYSQL_HOST'):
        pytest.skip('Disposable MySQL is configured in CI')
    from local_runtime import test_engine
    engine = test_engine()
    prefix = 'academy_migration_' + uuid4().hex[:8]
    old_accounts, old_academies, profiles = (prefix + suffix for suffix in ('_accounts', '_academies', '_profiles'))
    sql = (Path(__file__).resolve().parents[2] / 'docs/database/migrations/20261111_academy_accounts.sql').read_text(encoding='utf-8')
    sql = sql.replace('w6_accounts', old_accounts).replace('w5_academies', old_academies).replace('w6_academy_profiles', profiles)
    statements = [line for line in sql.splitlines() if not line.lstrip().startswith('--')]
    try:
        with engine.connect() as connection:
            connection.exec_driver_sql(f"CREATE TABLE {old_accounts} (user_id VARCHAR(36) PRIMARY KEY) ENGINE=InnoDB CHARSET=utf8mb4 COLLATE=utf8mb4_bin")
            connection.exec_driver_sql(f"CREATE TABLE {old_academies} (id VARCHAR(36) PRIMARY KEY) ENGINE=InnoDB CHARSET=utf8mb4 COLLATE=utf8mb4_bin")
            connection.exec_driver_sql(f"INSERT INTO {old_accounts} VALUES ('existing-parent')")
            connection.commit()
            for _ in range(2):
                for statement in '\n'.join(statements).split(';'):
                    if statement.strip():
                        connection.exec_driver_sql(statement).close()
            assert connection.exec_driver_sql(f"SELECT account_type FROM {old_accounts} WHERE user_id='existing-parent'").scalar_one() == 'parent'
    finally:
        with engine.connect() as connection:
            for table in (profiles, old_accounts, old_academies):
                connection.exec_driver_sql(f"DROP TABLE IF EXISTS {table}")
        engine.dispose()
