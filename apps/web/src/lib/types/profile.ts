export interface UserProfile {
  id: string;
  name: string;
  email: string;
  image: string | null;
  bio: string;
  role: string;
  status: string;
  /** 顶栏天气：成员选定的唯一城市；未设置时三项均为 null */
  weatherCity: string | null;
  weatherLat: number | null;
  weatherLon: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface DailyUsage {
  date: string;
  tokens: number;
  costUsd: number;
}

export interface UserStats {
  range: { from: string; to: string; timezone: string };
  year: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    totalTokens: number;
    costUsd: number;
  };
  /** 近一年逐日 Token 与估算费用（从 range.from 到 range.to 升序，无消耗日补 0，固定 365 项） */
  daily: DailyUsage[];
  /** 近一年单日 Token 消耗最高的一天；没有消耗时为 null */
  dailyPeak: { date: string; tokens: number } | null;
  streak: { current: number; todayActive: boolean; lastActiveDate: string | null };
  totalActiveDays: number;
}

export interface UserProfilePayload {
  profile: UserProfile;
  stats: UserStats;
}

export type { CityCandidate, WeatherSnapshot } from "@phalanx/shared";

/** 平台级天气服务配置（管理员可读；私钥只回「是否已配置」，永不回传原文或密文） */

export interface WeatherServiceState {
  enabled: boolean;
  apiHost: string;
  keyId: string;
  issuer: string;
  projectId: string;
  hasPrivateKey: boolean;
  ready: boolean;
}
