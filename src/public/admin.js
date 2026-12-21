document.addEventListener('DOMContentLoaded', () => {
	// Confirm dialogs for destructive actions
	const confirmButtons = document.querySelectorAll('[data-confirm]');
	confirmButtons.forEach((btn) => {
		btn.addEventListener('click', (e) => {
			const message = btn.getAttribute('data-confirm');
			if (!window.confirm(message)) {
				e.preventDefault();
				return false;
			}
		});
	});

	// Auto-dismiss flash messages after a delay
	const flashEl = document.getElementById('flash');
	if (flashEl) {
		setTimeout(() => {
			flashEl.style.transition = 'opacity 0.3s';
			flashEl.style.opacity = '0';
			setTimeout(() => flashEl.remove(), 300);
		}, 3500);
	}

	// Copy-to-clipboard for API keys
	const copyButtons = document.querySelectorAll('[data-copy-text]');
	copyButtons.forEach((btn) => {
		btn.addEventListener('click', async (e) => {
			e.preventDefault();
			const text = btn.getAttribute('data-copy-text');
			try {
				await navigator.clipboard.writeText(text);
				if (btn.classList.contains('id-chip')) {
					btn.classList.add('copied');
					setTimeout(() => btn.classList.remove('copied'), 1500);
					return;
				}
				const originalText = btn.innerText;
				btn.innerText = 'Copied!';
				setTimeout(() => {
					btn.innerText = originalText;
				}, 2000);
			} catch (err) {
				console.error('Failed to copy:', err);
			}
		});
	});

	// "More actions" menus: close when clicking elsewhere, pressing Escape or opening another one
	const menus = document.querySelectorAll('details.menu');
	document.addEventListener('click', (e) => {
		menus.forEach((menu) => {
			if (menu.open && !menu.contains(e.target)) menu.open = false;
		});
	});
	document.addEventListener('keydown', (e) => {
		if (e.key !== 'Escape') return;
		menus.forEach((menu) => {
			if (menu.open) {
				menu.open = false;
				menu.querySelector('summary')?.focus();
			}
		});
	});
	menus.forEach((menu) => {
		menu.addEventListener('toggle', () => {
			if (!menu.open) return;
			menus.forEach((other) => {
				if (other !== menu) other.open = false;
			});
		});
	});

	// Conditional fields: <div data-show-when="format=seed"> is shown only while the radio or
	// select named "format" has the value "seed"; hidden fields are disabled so they are not sent.
	const conditionals = document.querySelectorAll('[data-show-when]');
	const refreshConditionals = () => {
		conditionals.forEach((el) => {
			const [name, expected] = el.getAttribute('data-show-when').split('=');
			const form = el.closest('form') || document;
			const field = form.querySelector(`[name="${name}"]:checked`) || form.querySelector(`select[name="${name}"]`);
			const visible = (field ? field.value : '') === expected;
			el.hidden = !visible;
			el.querySelectorAll('input, select, textarea').forEach((input) => {
				input.disabled = !visible;
			});
		});
	};
	if (conditionals.length) {
		document.addEventListener('change', refreshConditionals);
		refreshConditionals();
	}
});
