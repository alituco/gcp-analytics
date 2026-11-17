import { bootstrapAccessTestDatabase } from "../services/accessV2/databaseTestSupport";

// The helper requires an exact, explicitly opted-in isolated test database.
bootstrapAccessTestDatabase()
  .then(() => {
    console.log("Isolated access/authentication test schema prepared.");
  })
  .catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : "Test preparation failed",
    );
    process.exitCode = 1;
  });
