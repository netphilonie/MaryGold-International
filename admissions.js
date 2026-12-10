const form = document.getElementById('application-form');
const status = document.getElementById('application-status');

if (form && status) {
  const button = form.querySelector('[type="submit"]');
  const originalButtonText = button.textContent;
  const labels = {
    parentName: 'Parent or guardian name',
    parentEmail: 'Parent or guardian email',
    parentPhone: 'Phone number',
    childName: 'Child’s name',
    level: 'Class applying for',
    schoolType: 'Day or boarding'
  };

  function showStatus(type, message) {
    status.className = `application-status ${type}`;
    status.textContent = message;
    status.hidden = false;
  }

  form.addEventListener('input', event => event.target.removeAttribute('aria-invalid'));
  form.addEventListener('change', event => event.target.removeAttribute('aria-invalid'));

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const fields = [...form.elements].filter(field => field.name !== 'website' && field.willValidate);
    const invalid = fields.filter(field => !field.checkValidity());

    if (invalid.length) {
      invalid.forEach(field => field.setAttribute('aria-invalid', 'true'));
      invalid[0].focus();
      showStatus('error', `Please check: ${invalid.map(field => labels[field.name] || field.name).join(', ')}.`);
      return;
    }

    const payload = Object.fromEntries(new FormData(form).entries());
    button.disabled = true;
    button.textContent = 'Sending application…';
    showStatus('loading', 'Sending your application securely. Please wait.');

    try {
      const response = await fetch('/api/applications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        if (Array.isArray(result.fields)) {
          result.fields.forEach(name => form.elements[name]?.setAttribute('aria-invalid', 'true'));
        }
        throw new Error(result.error || 'We could not send your application. Please try again.');
      }

      form.reset();
      const receipt = result.reference ? ` Your reference number is ${result.reference}.` : '';
      showStatus('success', `Your application has been received.${receipt} The school will contact you using the details you provided.`);
    } catch (error) {
      showStatus('error', error.message || 'We could not reach the school. Your application may not have been saved; please try again.');
    } finally {
      button.disabled = false;
      button.textContent = originalButtonText;
    }
  });
}
