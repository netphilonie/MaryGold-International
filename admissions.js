const form = document.getElementById('application-form');
const status = document.getElementById('application-status');

if (form && status) {
  const labels = {
    parentName: 'Parent or guardian name',
    parentEmail: 'Parent or guardian email',
    parentPhone: 'Phone number',
    childName: 'Child’s name',
    level: 'Class applying for',
    schoolType: 'Day or boarding',
    emailUpdates: 'Email update consent'
  };

  function showStatus(type, message) {
    status.className = `application-status ${type}`;
    status.textContent = message;
    status.hidden = false;
  }

  form.addEventListener('input', event => event.target.removeAttribute('aria-invalid'));
  form.addEventListener('change', event => event.target.removeAttribute('aria-invalid'));

  form.addEventListener('submit', event => {
    event.preventDefault();
    const fields = [...form.elements].filter(field => field.willValidate);
    const invalid = fields.filter(field => !field.checkValidity());

    if (invalid.length) {
      invalid.forEach(field => field.setAttribute('aria-invalid', 'true'));
      invalid[0].focus();
      showStatus('error', `Please check: ${invalid.map(field => labels[field.name] || field.name).join(', ')}.`);
      return;
    }

    showStatus('error', 'This page is currently a visual demo. Your information was not sent or saved. Please contact the school office to apply.');
  });
}
