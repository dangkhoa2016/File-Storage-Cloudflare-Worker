// Error response helper.
// Shape: { error: string, code: string, details?: array }

function send_error(c, status_code, code, message, details) {
  const body = { error: message, code };

  if (details !== undefined)
    body.details = details;

  return c.json(body, status_code);
}

export { send_error };
