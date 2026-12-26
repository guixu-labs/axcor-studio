"""Example of a second call shape with a legacy positional argument."""


def test_legacy_submit(client):
    assert client.submit_task("fixture-order", "low")
