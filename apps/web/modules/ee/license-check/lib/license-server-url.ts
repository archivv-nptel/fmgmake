type TLicenseServerEnvironment = "production" | "staging";

// `URL` lowercases the host and keeps the brackets around an IPv6 address.
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

const parseOrigin = (value: string): URL | null => {
  try {
    const url = new URL(value);
    const isHttp = url.protocol === "http:" || url.protocol === "https:";
    return isHttp && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
};

const LICENSE_SERVER_ORIGINS = {
  production: "https://ee.formbricks.com",
  staging: "https://staging.ee.formbricks.com",
};

export const getDefaultLicenseServerUrl = (environment: TLicenseServerEnvironment): string =>
  LICENSE_SERVER_ORIGINS[environment];

/** Production can select an official server. Development also supports a loopback license fixture. */
export const resolveLicenseServerUrl = ({
  nodeEnv,
  environment,
  overrideUrl,
}: {
  nodeEnv: string | undefined;
  environment: TLicenseServerEnvironment;
  overrideUrl: string | undefined;
}): string => {
  const defaultUrl = getDefaultLicenseServerUrl(environment);
  const url = overrideUrl ? parseOrigin(overrideUrl) : null;
  if (!url) return defaultUrl;

  if (Object.values(LICENSE_SERVER_ORIGINS).includes(url.origin)) return url.origin;
  const isLoopback = LOOPBACK_HOSTNAMES.has(url.hostname) || url.hostname.endsWith(".localhost");
  return nodeEnv === "development" && isLoopback ? url.origin : defaultUrl;
};
