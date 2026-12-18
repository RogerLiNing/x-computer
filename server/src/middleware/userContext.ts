import { randomBytes } from 'node:crypto';
/** Server-verified sessions select the user. Header/query IDs are only consistency hints. */

import type { Request, Response, NextFunction } from 'express';
import { serviceTokenMatches } from '../auth/sessionAuth.js';

// ── 扩展 Express Request ──────────────────────────────────

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** 当前请求关联的用户 ID（由 userContext 中间件注入） */
      userId: string;
      /** 匿名访问时的独立沙箱键（避免回落共享全局 sandbox） */
      anonSandboxKey?: string;
    }
  }
}

/** 无需登录即可访问的路径（登录/注册/验证码等） */
const AUTH_PUBLIC_PATHS = [
  '/api/auth/logout',
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/captcha',
  '/api/auth/settings',
  '/api/llm/config',
  '/api/health',
];

const ANON_COOKIE = 'x-anon-sandbox';
const ANON_COOKIE_RE = /(?:^|;\s*)x-anon-sandbox=([\w-]{8,64})(?:;|$)/;

function ensureAnonSandboxKey(req: Request, res: Response): string {
  const raw = typeof req.headers.cookie === 'string' ? req.headers.cookie : '';
  const matched = raw.match(ANON_COOKIE_RE)?.[1];
  if (matched) return matched;
  const key = randomBytes(16).toString('hex');
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.append('Set-Cookie', `${ANON_COOKIE}=${key}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`);
  return key;
}

function isPublicPath(method: string, fullPath: string): boolean {
  if (AUTH_PUBLIC_PATHS.includes(fullPath)) return true;
  if (method === 'GET' && fullPath === '/api/auth/oauth/status') return true;
  if (method === 'POST' && ['/api/auth/request-password-reset', '/api/auth/reset-password'].includes(fullPath)) return true;
  // 公开分享链接（token 自带鉴权）
  if (method === 'GET' && /^\/api\/chat\/shared\/[^/]+$/.test(fullPath)) return true;
  return false;
}

export function userContextMiddleware(allowAnonymous = false) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const fullPath=(req.originalUrl || req.path).split('?')[0];
    try {
      if((req.method==='GET'||req.method==='POST')&&/^\/api\/apps\/preview\/[\w-]{1,128}\/[\w-]{43}\//.test(fullPath)){req.userId='anonymous';next();return;}
      if(req.method==='GET'&&/^\/api\/x-apps\/backend\/kv\/[^/]+$/.test(fullPath)&&typeof req.headers['x-app-read-token']==='string'){req.userId='anonymous';next();return;}
      if(req.headers.origin==='null'){res.status(403).json({error:'隔离预览不能访问账户接口'});return;}
      if(fullPath==='/api/workflow/execute-task') {
        if(!serviceTokenMatches(req.headers.authorization)) {res.status(401).json({error:'工作流回调未认证'});return;}
        const id=req.body?.userId;
        if(typeof id!=='string'||!/^[\w-]{1,128}$/.test(id)) {res.status(400).json({error:'无效工作流用户'});return;}
        req.userId=id;next();return;
      }
      const session=await req.app.locals.sessions.authenticate(req.headers.cookie);
      if(session) {
        const claimed=req.headers['x-user-id'] || req.query.userId;
        if(claimed && claimed!==session.userId) {res.status(403).json({error:'身份与登录会话不一致'});return;}
        req.userId=session.userId;next();return;
      }
      if(isPublicPath(req.method, fullPath)) {req.userId='anonymous';next();return;}
      if(req.method==='GET' && /^\/api\/x-apps\/backend\/kv\//.test(fullPath) && typeof req.headers['x-app-read-token']==='string') {req.userId='anonymous';next();return;}
      if(allowAnonymous && !req.headers['x-user-id'] && !req.query.userId) {req.userId='anonymous';req.anonSandboxKey=ensureAnonSandboxKey(req,res);next();return;}
      res.status(401).json({error:'请先登录',code:'UNAUTHORIZED'});
    } catch {res.status(503).json({error:'登录验证暂不可用'});}
  };
}
