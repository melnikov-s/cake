export const workingSessionsLabel = (count: number) =>
  `Waiting for ${count} working ${count === 1 ? "session" : "sessions"}`;

export const batchDeadlineLabel = (left: string) =>
  `Starts in ${left.replace(/ min$/, left === "1 min" ? " minute" : " minutes").replace(/ s$/, left === "1 s" ? " second" : " seconds")} at the latest`;
