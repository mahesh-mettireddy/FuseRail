from backend.release_graph import ReleaseController


def test_release_request_stops_at_human_approval_boundary() -> None:
    controller = ReleaseController()

    thread_id, status = controller.request("experiment-test")

    assert status == ("approval_required" if controller.available else "unavailable")
    assert controller.status(thread_id) == status
    if controller.available:
        assert controller.decide(thread_id, approved=True) == "approved"
        assert controller.status(thread_id) == "approved"


def test_release_rejection_is_persisted() -> None:
    controller = ReleaseController()
    thread_id, status = controller.request("experiment-test")

    if status == "approval_required":
        assert controller.decide(thread_id, approved=False) == "rejected"
        assert controller.status(thread_id) == "rejected"
