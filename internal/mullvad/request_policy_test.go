package mullvad

import (
	"encoding/json"
	"testing"
)

func TestDocumentCannotOvertakeQueuedNavigationStart(t *testing.T) {
	s := &Session{events: []Event{{Method: RequestPolicyEvent}}}
	if requests := s.DrainRequests(); len(requests) != 1 {
		t.Fatal("expected the first request to be waiting for approval")
	}
	// A fast page can finish while the controller is replying to that
	// request, between DrainRequests and Drain in the same poll cycle.
	s.events = append(s.events, Event{Method: "desktop.management"},
		Event{Method: "browsingContext.navigationStarted"}, Event{Method: "network.beforeRequestSent"},
		Event{Method: "browsingContext.navigationCommitted"}, Event{Method: "browsingContext.load"})
	if ready := s.Drain(); len(ready) != 1 || ready[0].Method != "desktop.management" {
		t.Fatal("document completion passed the start of its own navigation")
	}
	if requests := s.DrainRequests(); len(requests) != 2 || requests[0].Method != "browsingContext.navigationStarted" {
		t.Fatal("navigation start or request method was lost")
	}
	if ready := s.Drain(); len(ready) != 2 || ready[0].Method != "browsingContext.navigationCommitted" || ready[1].Method != "browsingContext.load" {
		t.Fatal("document completion was lost or reordered")
	}
}

func TestDisconnectedWindowDrainsLastAction(t *testing.T) {
	s := &Session{events: []Event{{Method: RequestPolicyEvent}, {Method: "desktop.management"}}}
	if len(s.Drain()) != 0 || !s.HasPendingEvents() {
		t.Fatal("reported connection loss before the queued window close")
	}
	if len(s.DrainRequests()) != 1 || len(s.Drain()) != 1 || s.HasPendingEvents() {
		t.Fatal("queued request or window action was lost")
	}
}

func TestRequestPolicyMessagesUseTheBrowserContext(t *testing.T) {
	const payload = `{"context":"tab-a","document":false,"request":{"request":"1","url":"https://example.test/asset.js","method":"GET"}}`
	for _, tc := range []struct {
		name, channel, source, kind string
		keep, policy                bool
	}{
		{"browser policy", requestPolicyChannel, "browser-chrome", "string", true, true},
		{"page is not the policy authority", requestPolicyChannel, "tab-a", "string", false, false},
		{"missing sender", requestPolicyChannel, "", "string", false, false},
		{"unexpected payload type", requestPolicyChannel, "browser-chrome", "object", false, false},
		{"normal page message", "shanshui", "tab-a", "string", true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data, e := json.Marshal(map[string]any{"channel": tc.channel, "source": map[string]string{"context": tc.source}, "data": map[string]string{"type": tc.kind, "value": payload}})
			if e != nil {
				t.Fatal(e)
			}
			original := Event{Method: "script.message", Params: data}
			event, ok := original.decodePolicyMessage("browser-chrome")
			if ok != tc.keep || (event.Method == RequestPolicyEvent) != tc.policy {
				t.Fatalf("kept=%t method=%q", ok, event.Method)
			}
			if tc.policy && (string(event.Params) != payload || !event.needsRequestPump()) {
				t.Fatal("request decision was not queued for immediate processing")
			}
			if ok && !tc.policy && (event.Method != original.Method || string(event.Params) != string(original.Params)) {
				t.Fatal("ordinary page message changed")
			}
		})
	}
}
