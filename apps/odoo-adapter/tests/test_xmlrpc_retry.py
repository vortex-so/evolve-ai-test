from __future__ import annotations

import http.client
import socket
import threading
import xmlrpc.client
from xmlrpc.server import SimpleXMLRPCRequestHandler, SimpleXMLRPCServer

import pytest
from odoo_mcp.odoo_client import OdooClient, RedirectTransport

from odoo_adapter.upstream_worker import _patch_upstream


@pytest.mark.parametrize("patched", [False, True], ids=["stdlib-replays", "patched-no-replay"])
def test_disconnect_after_commit(monkeypatch: pytest.MonkeyPatch, patched: bool) -> None:
    """A lost response must not replay a mutation that already committed."""
    monkeypatch.setenv("ODOO_MCP_RETRY_ATTEMPTS", "0")
    monkeypatch.delenv("HTTP_PROXY", raising=False)
    monkeypatch.setattr(OdooClient, "_connect_xmlrpc", OdooClient._connect_xmlrpc)
    monkeypatch.setattr(RedirectTransport, "request", RedirectTransport.request)
    _patch_upstream()
    if not patched:
        # Control: the adapter's previous delegation secretly retries once.
        monkeypatch.setattr(RedirectTransport, "request", xmlrpc.client.Transport.request)

    committed = 0

    def commit() -> int:
        nonlocal committed
        committed += 1
        return committed

    class DropFirstResponse(SimpleXMLRPCRequestHandler):
        def do_POST(self) -> None:
            body = self.rfile.read(int(self.headers["Content-Length"]))
            response = self.server._marshaled_dispatch(body)
            if committed == 1:
                self.connection.shutdown(socket.SHUT_RDWR)
                self.connection.close()
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/xml")
            self.send_header("Content-Length", str(len(response)))
            self.end_headers()
            self.wfile.write(response)

    with SimpleXMLRPCServer(
        ("127.0.0.1", 0), requestHandler=DropFirstResponse, logRequests=False
    ) as server:
        server.register_function(commit)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            transport = RedirectTransport(timeout=2, use_https=False)
            with xmlrpc.client.ServerProxy(
                f"http://127.0.0.1:{server.server_address[1]}", transport=transport
            ) as client:
                if patched:
                    with pytest.raises(http.client.RemoteDisconnected):
                        client.commit()
                else:
                    assert client.commit() == 2
            assert committed == (1 if patched else 2)
            print(f"patched={patched} committed_operations={committed}")
        finally:
            server.shutdown()
            thread.join(timeout=3)
            assert not thread.is_alive()
