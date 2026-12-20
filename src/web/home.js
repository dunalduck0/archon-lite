export function sessions(list, user, sort = 'activity-desc', creator, participant) {
  const [field, direction] = sort.split('-');
  if (creator === 'me') creator = user;
  if (participant === 'me') participant = user;
  const rows = list.filter(row => (!creator || creator === row.creator) &&
    (!participant || row.participants.includes(participant)));
  const compare = field === 'title' ? (a, b) => a.title.localeCompare(b.title) :
    (a, b) => Date.parse(a[field]) - Date.parse(b[field]);
  return rows.sort((a, b) => direction === 'asc' ? compare(a, b) : compare(b, a));
}

export const utc = activity => new Date(activity).toISOString().replace('T', ' ').replace('Z', ' UTC');

export function marks({ status, prs }) {
  return [{ text: status, className: `mark ${status}` },
    ...prs.map(state => ({ text: `PR · ${state}`, className: `mark ${state}` }))];
}
