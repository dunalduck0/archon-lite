export type Deadline = (expire: () => void) => () => void;

export const afterMinute: Deadline = expire => {
  const timer = setTimeout(expire, 60_000);
  return () => clearTimeout(timer);
};
