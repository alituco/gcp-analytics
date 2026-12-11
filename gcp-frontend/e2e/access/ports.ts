const selection = process.env.ACCESS_BROWSER_PORTS ?? "default";
if (!["default", "isolated"].includes(selection))
  throw new Error("Unsupported synthetic preview ports");
export const frontendPort = selection === "isolated" ? 3046 : 3040;
export const backendPort = selection === "isolated" ? 4046 : 4041;
export const frontendOrigin = `http://localhost:${frontendPort}`;
export const backendOrigin = `http://127.0.0.1:${backendPort}`;
