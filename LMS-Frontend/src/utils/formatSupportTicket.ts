export const ticketLabel = (value: string) => value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, ' ');
export const ticketDate = (value: string) => new Date(value).toLocaleString();
