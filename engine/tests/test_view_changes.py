from fastapi.testclient import TestClient

from fire_engine.app import create_app


def test_view_changes_are_shared_and_door_scoped():
    _, fire = create_app(port=9711, name="fire", warm=False)
    changes = fire.state.view_changes
    _, myapp = create_app(port=9712, name="myapp", warm=False, view_changes=changes)
    with (
        TestClient(fire).websocket_connect("/ws/view-changes") as fire_socket,
        TestClient(myapp).websocket_connect("/ws/view-changes") as myapp_socket,
        TestClient(fire).websocket_connect("/ws/view-changes", headers={"authorization": "Bearer fixture"}) as agent,
    ):
        assert fire_socket.receive_json() == {"reset": True}
        assert myapp_socket.receive_json() == {"reset": True}
        assert agent.receive_json() == {"reset": True}
        changes.publish("close", "fire")
        changes.publish("homes")
        assert fire_socket.receive_json() == {"topic": "close"}
        assert fire_socket.receive_json() == {"topic": "homes"}
        assert myapp_socket.receive_json() == {"topic": "homes"}
        assert agent.receive_json() == {"topic": "close"}
        assert agent.receive_json() == {"topic": "homes"}
        changes.publish("phone")
        changes.publish("models", value={"readAt": 1})
        assert fire_socket.receive_json() == {"topic": "phone"}
        assert agent.receive_json() == {"topic": "models", "value": {"readAt": 1}}
