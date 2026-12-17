# Night Shift Crew

A small team of AI agents that cleans up code overnight, while you sleep.

> **Status:** just started. Being built for the [Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift), December 17–23, 2026.

## The idea

Every codebase collects small problems that nobody has time to fix. The night shift crew will work through them:

1. Read the open SonarQube issues in a repository.
2. Pick the ones that are safe to fix.
3. Hand each one to Tirion, which writes the fix on a separate branch.
4. Run the tests and wait for the SonarQube quality gate. Nothing merges unless both pass.
5. Leave a morning report: what was fixed, what failed, and what needs a person.

## Built with

- [Tirion](https://www.tirioncode.com/), Sonar's coding agent, writes the code.
- [Omega](https://github.com/future-agi/omega), Future AGI's agent framework, runs the agents and saves their progress.
- [SonarQube Cloud](https://www.sonarsource.com/products/sonarqube/cloud/) checks every change.

Other AI tools used: Claude Code, for research, setup and planning.

## Running it

Setup steps will be added with the first working version.

## License

[Apache-2.0](LICENSE)
