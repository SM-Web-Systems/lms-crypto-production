export const supportDeliveryTables = ['support_event_deliveries'];

export const supportDeliverySchema = `
CREATE TABLE IF NOT EXISTS support_event_deliveries (
  event_id TEXT NOT NULL REFERENCES support_ticket_events(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notification_id TEXT UNIQUE REFERENCES notifications(id) ON DELETE SET NULL,
  email_outbox_id INTEGER UNIQUE REFERENCES email_outbox(id) ON DELETE SET NULL,
  PRIMARY KEY (event_id, user_id)
);
`;
