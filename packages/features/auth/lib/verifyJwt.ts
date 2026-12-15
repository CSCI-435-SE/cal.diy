import process from "node:process";
import { jwtVerify } from "jose";

import { WEBSITE_URL } from "@calcom/lib/constants";

const verifyJwt = (jwt: string) => {
  const secret = new TextEncoder().encode(process.env.CALENDSO_ENCRYPTION_KEY);

  return jwtVerify(jwt, secret, {
    issuer: WEBSITE_URL,
    audience: `${WEBSITE_URL}/auth/login`,
    algorithms: ["HS256"],
  });
};

export default verifyJwt;
