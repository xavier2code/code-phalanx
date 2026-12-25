/**
 * 出站白名单相关的固定网络参数。
 * 这些容器与平台服务共用 compose 网络，通过固定 IP 段把 iptables 规则
 * 精确限定在「需要出网的一次性容器」上，api / worker / postgres / caddy 不受影响。
 *
 * 172.18.250.0/24、172.18.251.0/24 与 172.18.252.0/24 位于 compose 默认子网 172.18.0.0/16 内，
 * 但远离 Docker 默认分配的低位地址，正常不会冲突。
 */
export const PI_CONTAINER_SUBNET = "172.18.250.0/24";
export const SKILL_IMPORT_CONTAINER_SUBNET = "172.18.251.0/24";
export const DEPENDENCY_INSTALL_CONTAINER_SUBNET = "172.18.252.0/24";

/** Pi 容器可用 IP：172.18.250.10 ~ 172.18.250.99，并发上限远低于此 */
export const PI_IP_RANGE: readonly [string, string] = ["172.18.250.10", "172.18.250.99"];
/** 技能导入容器可用 IP：172.18.251.10 ~ 172.18.251.39 */
export const SKILL_IMPORT_IP_RANGE: readonly [string, string] = ["172.18.251.10", "172.18.251.39"];
/** 依赖安装容器始终只允许访问 npm 官方 registry。 */
export const DEPENDENCY_INSTALL_IP_RANGE: readonly [string, string] = ["172.18.252.10", "172.18.252.39"];

/** compose 网络名由项目目录名决定；worker 与 api 同在一个 compose 项目 */
export const COMPOSE_NETWORK = "code-phalanx_default";
