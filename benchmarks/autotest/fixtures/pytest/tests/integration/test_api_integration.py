from src.integration.api import api_value


def test_api_integration():
    assert api_value() == 9
