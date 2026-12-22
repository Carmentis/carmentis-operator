/**
 * Page of a Carmentis Desk interaction (`/desk/interactions/:id`): relays the JSON-RPC request
 * prepared by the operator to the user's Carmentis Desk, then posts Desk's answer back to the
 * operator, which verifies it.
 *
 * Depends on the `@cmts-dev/carmentis-desk-connect-js` UMD bundle (global `CarmentisConnect`).
 * The JSON-RPC request is read from a data attribute (HTML-escaped by the template), never
 * inlined in a script, since it holds data chosen by the client (e.g. the payload to sign).
 */
(function () {
	const root = document.getElementById('desk-interaction');
	const interactionId = root.dataset.interactionId;
	const relayUrl = root.dataset.relayUrl;
	const rpcRequest = JSON.parse(root.dataset.rpcRequest);
	const openButton = document.getElementById('desk-open-btn');
	const declineButton = document.getElementById('desk-decline-btn');
	const errorEl = document.getElementById('desk-interaction-error');
	const doneEl = document.getElementById('desk-interaction-done');

	function showError(message) {
		errorEl.textContent = message;
		errorEl.style.display = '';
	}

	function setBusy(busy) {
		openButton.disabled = busy;
		declineButton.disabled = busy;
	}

	async function postAnswer(body) {
		const res = await fetch(`/desk/interactions/${encodeURIComponent(interactionId)}/answer`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
		});
		const data = await res.json().catch(() => ({}));
		if (!res.ok) throw new Error(data.message || 'The answer could not be sent');
		return data;
	}

	function finish(outcome) {
		document.getElementById('desk-interaction-actions').style.display = 'none';
		if (outcome.status === 'completed') {
			doneEl.textContent = 'Done. You can go back to the application.';
			doneEl.style.display = '';
		} else {
			showError(`The request was not completed (${outcome.rejectionReason || outcome.status}).`);
		}
		if (outcome.redirectUrl) window.location.assign(outcome.redirectUrl);
	}

	/** Opens Desk through the relay and resolves with the `result` of its answer. */
	function askDesk() {
		return new Promise((resolve, reject) => {
			let popup;
			let settled = false;
			// settle before closing: in desk-connect-js v2, close() synchronously fires onClose
			const settle = (callback, value) => {
				if (settled) return;
				settled = true;
				callback(value);
				popup.close();
			};
			popup = window.CarmentisConnect.createCarmentisJsonRpcPopup({
				relayUrl,
				title: root.dataset.title,
				request: {
					jsonrpc: '2.0',
					id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
					method: rpcRequest.method,
					params: rpcRequest.params,
				},
				onResponse(response) {
					settle(resolve, response.result);
				},
				onError(err) {
					console.error('Carmentis Desk error:', err);
					settle(reject, new Error(err.message || 'Carmentis Desk did not complete the request'));
				},
				onClose() {
					if (settled) return;
					settled = true;
					reject(new Error('Carmentis Desk was closed before answering. You can try again.'));
				},
			});
			popup.open().catch((err) => settle(reject, err));
		});
	}

	openButton.addEventListener('click', async () => {
		errorEl.style.display = 'none';
		if (!window.CarmentisConnect) {
			showError('The Carmentis Desk connector did not load.');
			return;
		}
		setBusy(true);
		try {
			// a Desk error (closed popup, relay issue…) leaves the interaction open: the user may retry
			const result = await askDesk();
			finish(await postAnswer({ result }));
		} catch (err) {
			showError(err.message || 'Carmentis Desk did not complete the request.');
			setBusy(false);
		}
	});

	declineButton.addEventListener('click', async () => {
		setBusy(true);
		try {
			finish(await postAnswer({ declined: true }));
		} catch (err) {
			showError(err.message);
			setBusy(false);
		}
	});
})();
