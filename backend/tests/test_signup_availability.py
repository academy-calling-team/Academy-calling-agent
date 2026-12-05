from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select, update

from api import create_app
from schema import accounts, sessions, users
from service import Service
from signup_rate_limit import SignupAvailabilityLimiter

PATH = '/auth/login-name-availability'


@pytest.fixture
def site(tmp_path):
    engine = create_engine(f'sqlite:///{tmp_path / "signup.sqlite"}')
    service = Service(engine)
    service.initialize()
    try:
        with TestClient(create_app(engine, 'test-internal-key', service, with_auth=True)) as client:
            yield engine, client
    finally:
        engine.dispose()


def counts(engine):
    with engine.connect() as connection:
        return tuple(connection.scalar(select(func.count()).select_from(t))
                     for t in (users, accounts, sessions))


def register(client, name, account_type='parent'):
    return client.post('/auth/register', json=dict(
        login_name=name, password='Synthetic_Test_Pass123!', terms_agreed=True,
        overseas_transfer_agreed=True, account_type=account_type))


def test_lookup_does_not_create_or_reserve_account(site):
    engine, client = site
    before = counts(engine)
    for _ in range(2):
        reply = client.post(PATH, json={'login_name': 'demo_signup'})
        assert reply.status_code == 200
        assert reply.json() == {'available': True}
        assert reply.headers['cache-control'] == 'no-store'
        assert 'set-cookie' not in reply.headers
    assert counts(engine) == before
    assert register(client, 'demo_signup', 'academy').status_code == 201

    with engine.begin() as connection:
        connection.execute(update(accounts).where(accounts.c.login_name == 'demo_signup').values(enabled=False))
    assert client.post(PATH, json={'login_name': 'demo_signup'}).json() == {'available': False}
    assert register(client, 'demo_signup').status_code == 409
    assert counts(engine) == (before[0] + 1, before[1] + 1, before[2])


@pytest.mark.parametrize('body', [
    {}, {'login_name': 'xy'}, {'login_name': 'Aaa'}, {'login_name': 'a' * 33},
    {'login_name': 'a a'}, {'login_name': 'valid_name', 'password': 'must-not-echo'},
])
def test_lookup_rejects_invalid_or_unexpected_input(site, body):
    engine, client = site
    before = counts(engine)
    response = client.post(PATH, json=body)
    assert response.status_code == 422
    assert 'must-not-echo' not in response.text
    assert counts(engine) == before


def test_rate_limited_lookup_does_not_interfere_with_signup(site):
    _, client = site
    with patch('signup_rate_limit.monotonic', return_value=100) as clock:
        for attempt in range(30):
            reply = client.post(PATH, json={'login_name': 'demo_signup'},
                                headers={'X-Forwarded-For': f'192.0.2.{attempt + 1}'})
            assert reply.status_code == 200
        reply = client.post(PATH, json={'login_name': 'demo_signup'})
        assert reply.status_code == 429
        assert reply.headers['retry-after'] == '60'
        assert reply.headers['cache-control'] == 'no-store'
        assert register(client, 'demo_signup').status_code == 201
        clock.return_value = 160
        assert client.post(PATH, json={'login_name': 'demo_signup'}).json() == {'available': False}


def test_global_limit_bounds_distinct_peer_buckets():
    limiter = SignupAvailabilityLimiter()
    with patch('signup_rate_limit.monotonic', return_value=100) as clock:
        for peer in range(120):
            assert limiter.retry_after(str(peer)) is None
        assert limiter.retry_after('next') == 60
        clock.return_value = 159.5
        assert limiter.retry_after('next') == 1
        clock.return_value = 160
        assert limiter.retry_after('next') is None
