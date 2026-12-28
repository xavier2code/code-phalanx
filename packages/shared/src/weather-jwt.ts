import { createPrivateKey, sign } from "node:crypto";

/**
 * 和风天气 JWT 身份认证（Ed25519 / EdDSA）。
 *
 * Node 专用，不能从 @phalanx/shared 桶文件 re-export（浏览器会打包 node:crypto）。
 * 手动拼 header / payload，因此天然不含 typ / aud / nbf 这三个保留字段。
 */
export interface QWeatherCredential {
  /** 控制台凭据 ID */
  keyId: string;
  /** 开发者 ID，Q 开头 10 位 */
  issuer: string;
  /** 凭据所属项目 ID */
  projectId: string;
  /** PKCS8 PEM 私钥；只在内存里出现，不得写日志 / 事件 / 接口响应 */
  privateKeyPem: string;
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

export function signQWeatherJwt(
  credential: QWeatherCredential,
  nowSec: number = Math.floor(Date.now() / 1000),
): string {
  const header = b64url(JSON.stringify({ alg: "EdDSA", kid: credential.keyId }));
  const payload = b64url(
    JSON.stringify({
      iss: credential.issuer,
      sub: credential.projectId,
      // 回拨 30 秒容忍时钟误差；有效期 15 分钟，远小于上游允许的 24 小时
      iat: nowSec - 30,
      exp: nowSec + 900,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signature = sign(null, Buffer.from(signingInput), createPrivateKey(credential.privateKeyPem));
  return `${signingInput}.${b64url(signature)}`;
}