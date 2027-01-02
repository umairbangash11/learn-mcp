# Lesson progress

- **Step:** 07, multi-tenancy
- **Last finished:** instruction 7: the attack suite in `test/tenancy/` passes, and its results are in `TENANCY.md` (instruction 6, single sign-on, was skipped)
- **Next:** commit, then instruction 8 (deploy and test in Claude and ChatGPT)
- **At the first deploy (instruction 8), by hand:** set `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL`; sign up again, copy the demo sales into the new offices, and move one office to the enterprise tier with `npm run db:tier`; verify invited test users with `npm run auth:verify`
- **Check again later:** why a missing tier entry is refused; what a dedicated database does not separate; why Neon is saved before KV is cleared; what still protects data when a query forgets its `WHERE`
