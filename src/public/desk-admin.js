/** Reloads the admin page of a Carmentis Desk interaction once the user has answered. */
(function () {
	const section = document.getElementById('awaiting');
	if (!section || !section.dataset.statusUrl) return;
	const progress = document.getElementById('desk-progress');
	const poll = async () => {
		try {
			const response = await fetch(section.dataset.statusUrl, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
			if (response.ok) {
				const { status, opened } = await response.json();
				if (status !== 'awaiting') {
					window.location.reload();
					return;
				}
				if (opened && progress) progress.textContent = 'The page has been opened: waiting for the user to answer with Carmentis Desk.';
			}
		} catch {
			// network hiccup: try again later
		}
		setTimeout(poll, 2000);
	};
	setTimeout(poll, 2000);
})();
