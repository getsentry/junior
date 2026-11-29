// The pull request and repository of the shared GitHub HTTP fixture. It
// serves this pull request with one failed check.
export const pullRequest = "getsentry/junior#691";
export const repository = {
  full_name: "getsentry/junior",
  id: 1,
  name: "junior",
  owner: { login: "getsentry" },
};
export const repositoryRef = {
  id: repository.id,
  name: repository.name,
  url: "https://api.github.com/repos/getsentry/junior",
};

// The pull request that review Watch evals send reviews for. Its checks pass,
// and its diff, gh reads, and clone all show the same change.
export const reviewedPullRequest = "getsentry/deploy-bot#12";
export const reviewedRepository = {
  full_name: "getsentry/deploy-bot",
  id: 2,
  name: "deploy-bot",
  owner: { login: "getsentry" },
};
