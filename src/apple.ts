import { Buffer } from "node:buffer";
import { X509Certificate } from "node:crypto";
import { decode } from "cbor2";
import { verifyAttestation } from "node-app-attest";
import { z } from "zod";

const certificate = z.instanceof(Uint8Array);
const chain = z.object({
  attStmt: z.object({ x5c: z.tuple([certificate, certificate]) }),
});

function validCertificates(data: Uint8Array, now: number) {
  const [leaf, issuer] = chain.parse(decode(data)).attStmt.x5c;
  const client = new X509Certificate(leaf);
  const intermediate = new X509Certificate(issuer);
  return (
    !client.ca &&
    intermediate.ca &&
    [client, intermediate].every(
      (cert) =>
        Date.parse(cert.validFrom) <= now && now <= Date.parse(cert.validTo),
    )
  );
}

interface Enrollment {
  challenge: string;
  keyId: string;
  attestation: string;
}

export function appleVerifier(identity: {
  teamIdentifier: string;
  bundleIdentifier: string;
}) {
  return {
    enroll(
      { challenge, keyId, attestation }: Enrollment,
      environment: string,
      now: number,
    ) {
      try {
        const data = Buffer.from(attestation, "base64");
        if (!validCertificates(data, now)) {
          return null;
        }
        const verified = verifyAttestation({
          ...identity,
          challenge,
          keyId,
          attestation: data,
          allowDevelopmentEnvironment: environment === "development",
        });
        return verified.environment === environment ? verified.publicKey : null;
      } catch {
        return null;
      }
    },
  };
}
