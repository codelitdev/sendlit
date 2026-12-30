import { auth, authIssuer, validOAuthAudiences } from "../src/auth/better-auth";
import { pool } from "../src/db/client";
import { listTeamsForUser } from "../src/team/queries";
import { findUserByEmail } from "../src/user/queries";

const DEFAULT_SCOPES = [
  "openid",
  "profile",
  "email",
  "contacts:read",
  "contacts:write",
  "templates:read",
  "templates:write",
  "broadcasts:write",
  "sequences:read",
  "sequences:write",
];

function usage(): never {
  console.error("Usage: token <email> [--team team_...]");
  process.exit(1);
}

function parseArgs(argv: string[]) {
  const [email, ...rest] = argv;
  if (!email || email.startsWith("-")) usage();

  let teamId: string | undefined;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--team") {
      teamId = rest[i + 1];
      if (!teamId) usage();
      i += 1;
      continue;
    }
    usage();
  }

  return { email: email.toLowerCase(), teamId };
}

async function validateTeam(userId: string, teamId?: string) {
  const teams = await listTeamsForUser(userId);

  if (teamId) {
    if (!teams.some((team) => team.teamId === teamId)) {
      throw new Error(`Account is not a member of team ${teamId}.`);
    }
    return;
  }

  if (teams.length === 0) {
    throw new Error("Account does not belong to any team.");
  }

  if (teams.length > 1) {
    const choices = teams.map((team) => `${team.teamId} (${team.name})`).join(", ");
    throw new Error(
      `Account belongs to multiple teams. Pass --team. Teams: ${choices}`,
    );
  }
}

async function main() {
  const { email, teamId } = parseArgs(process.argv.slice(2));

  const user = await findUserByEmail(email);
  if (!user) {
    throw new Error(`No SendLit user exists for ${email}.`);
  }

  await validateTeam(user.id, teamId);

  const now = Math.floor(Date.now() / 1000);
  const response = await auth.api.signJWT({
    body: {
      payload: {
        sub: user.id,
        aud: validOAuthAudiences[0],
        azp: "sendlit-local-token",
        scope: DEFAULT_SCOPES.join(" "),
        iss: authIssuer,
        iat: now,
        exp: now + 60 * 60,
      },
    },
  });

  process.stdout.write(`${response.token}\n`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
