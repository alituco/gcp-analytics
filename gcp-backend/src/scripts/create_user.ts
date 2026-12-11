import "dotenv/config";
import { createUser, findUserByEmail } from "../repositories/users.repo";
import { hashPassword } from "../services/auth/passwords";

function arg(name: string) {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main() {
  const email = (arg("--email") || "").toLowerCase();
  const password = arg("--password") || "";
  const role = arg("--role") || "";

  if (!email || !password || !role) {
    console.log(
      "Usage: tsx src/scripts/create_user.ts --email you@x.com --password secret --role admin",
    );
    process.exit(1);
  }

  const existing = await findUserByEmail(email);
  if (existing) {
    console.log("User already exists:", existing.email);
    process.exit(0);
  }

  const passwordHash = await hashPassword(password);
  const user = await createUser(email, passwordHash, role);
  console.log("Created user:", user);
  process.exit(0);
}

main().catch((e) => {
  console.error("Failed:", e);
  process.exit(1);
});
