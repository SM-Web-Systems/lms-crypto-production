import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { AxiosError, AxiosHeaders } from 'axios';
import api from '../services/api';
import { AuthProvider } from '../context/AuthContext';
import { useAuth } from '../context/useAuth';
import SsoCallback from '../pages/SsoCallback';
import { ApiRequestError } from '../utils/apiError';
import type { User } from '../types/api';

const walletUser: User = {id:'wallet-user',name:'Wallet learner',email:'wallet@example.invalid',role:'student',walletAddress:null,walletLinkingStatus:'none',workspaces:['student'],defaultWorkspace:'student',permissions:['course.view']};
const internalUser: User = {...walletUser,id:'internal-user',email:'internal@example.invalid',role:'admin',workspaces:['admin'],defaultWorkspace:'admin'};
let signOut:(()=>Promise<string|null>)|undefined;
const originalAdapter=api.defaults.adapter;
const reads: string[] = [];
// Simulates the API's HttpOnly session cookie: set by login and POST /auth/session, cleared by logout.
let cookieToken: string | null = null;

function Session() {
  const auth=useAuth();signOut=auth.logout;
  return <><p data-testid="current-identity">{auth.user?.id || 'Signed out'}</p><Routes>
    <Route path="/internal" element={<><button onClick={()=>void auth.login(internalUser.email,'internal-password').catch(()=>{})}>Internal login</button><Link to="/sso-callback">Complete wallet return</Link></>}/>
    <Route path="/sso-callback" element={<SsoCallback/>}/>
    <Route path="/student" element={<p>Wallet dashboard</p>}/>
    <Route path="/admin" element={<p>Internal dashboard</p>}/>
  </Routes></>;
}
beforeEach(()=>{
  localStorage.clear();reads.length=0;cookieToken=null;
  window.history.replaceState({},'','/');
  api.defaults.adapter=async(config)=>{
    const bearer=String(AxiosHeaders.from(config.headers).get('Authorization') || '');
    if(config.url==='/auth/session')cookieToken=bearer.replace(/^Bearer /,'');
    if(config.url==='/auth/login')cookieToken='internal-token';
    if(config.url==='/auth/logout')cookieToken=null;
    if(config.url==='/auth/me')reads.push(`cookie:${cookieToken}`);
    const data=config.url==='/auth/login' ? {token:'internal-token',user:internalUser}
      : config.url==='/auth/session' ? {established:true}
      : cookieToken==='wallet-token' ? walletUser : internalUser;
    return {status:200,statusText:'OK',headers:{},config,data:{success:true,data}};
  };
});
afterEach(async()=>{vi.restoreAllMocks();if(signOut)await act(async()=>{await signOut!();});api.defaults.adapter=originalAdapter;});

describe('real AuthProvider and AmmaWallet callback composition',()=>{
  it('replaces an earlier in-memory internal token when local storage becomes available for SSO',async()=>{
    render(<MemoryRouter initialEntries={['/internal']}><AuthProvider><Session/></AuthProvider></MemoryRouter>);
    await waitFor(()=>expect(screen.getByTestId('current-identity')).toHaveTextContent('Signed out'));
    vi.spyOn(Storage.prototype,'setItem').mockImplementationOnce(()=>{throw new DOMException('Storage unavailable');});
    fireEvent.click(screen.getByText('Internal login'));
    await waitFor(()=>expect(screen.getByTestId('current-identity')).toHaveTextContent('internal-user'));
    window.history.replaceState({},'','/sso-callback#token=wallet-token');
    fireEvent.click(screen.getByText('Complete wallet return'));
    await waitFor(()=>expect(screen.getByTestId('current-identity')).toHaveTextContent('wallet-user'));
    expect(reads[reads.length-1]).toBe('cookie:wallet-token');
    expect(await screen.findByText('Wallet dashboard')).toBeInTheDocument();
  });
  it('finishes wallet navigation after provider-level outage recovery remounts the callback without its hash',async()=>{
    window.history.replaceState({},'','/sso-callback#token=wallet-token');
    const adapter=api.defaults.adapter as (config:any)=>Promise<any>;
    let online=false;
    api.defaults.adapter=async(config)=>{
      if(config.url==='/auth/me'&&!online)throw new ApiRequestError({status:503,message:'Fixture server outage'});
      return adapter(config);
    };
    render(<MemoryRouter initialEntries={['/sso-callback']}><AuthProvider><Session/></AuthProvider></MemoryRouter>);
    await waitFor(()=>expect(screen.getByText('Reconnect to your account')).toBeInTheDocument());
    expect(window.location.hash).toBe('');
    online=true;fireEvent.click(screen.getByText('Try again'));
    await waitFor(()=>expect(screen.getByText('Wallet dashboard')).toBeInTheDocument());
    expect(screen.getByTestId('current-identity')).toHaveTextContent('wallet-user');
    expect(screen.queryByText('Sign-in failed')).not.toBeInTheDocument();
  });
  it('can establish the wallet session in memory when browser persistence is unavailable',async()=>{
    window.history.replaceState({},'','/sso-callback#token=wallet-token');
    vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new DOMException('Storage denied');});
    render(<MemoryRouter initialEntries={['/sso-callback']}><AuthProvider><Session/></AuthProvider></MemoryRouter>);
    await waitFor(()=>expect(screen.getByText('Wallet dashboard')).toBeInTheDocument());
    expect(screen.getByTestId('current-identity')).toHaveTextContent('wallet-user');
    expect(reads.every(value=>value==='cookie:wallet-token')).toBe(true);
  });
  it('does not accept an older internal-login result after a wallet sign-in starts',async()=>{
    const adapter=api.defaults.adapter as (config:any)=>Promise<any>;
    let finish!:(value:any)=>void;
    let internalConfig:any;
    api.defaults.adapter=async(config)=>{
      if(config.url==='/auth/login'){internalConfig=config;return new Promise(resolve=>{finish=resolve;});}
      return adapter(config);
    };
    render(<MemoryRouter initialEntries={['/internal']}><AuthProvider><Session/></AuthProvider></MemoryRouter>);
    fireEvent.click(screen.getByText('Internal login'));
    await waitFor(()=>expect(finish).toBeDefined());
    window.history.replaceState({},'','/sso-callback#token=wallet-token');fireEvent.click(screen.getByText('Complete wallet return'));
    await waitFor(()=>expect(screen.getByText('Wallet dashboard')).toBeInTheDocument());
    await act(async()=>finish({status:200,statusText:'OK',headers:{},config:internalConfig,data:{success:true,data:{token:'late-internal-token',user:internalUser}}}));
    expect(screen.getByTestId('current-identity')).toHaveTextContent('wallet-user');
    expect(JSON.stringify({...localStorage})).not.toContain('wallet-token');
  });
  it('does not restore wallet identity after local logout during verification',async()=>{
    window.history.replaceState({},'','/sso-callback#token=wallet-token');
    const adapter=api.defaults.adapter as (config:any)=>Promise<any>;
    let finish!:(value:any)=>void;let requestConfig:any;
    api.defaults.adapter=async(config)=>{
      if(config.url==='/auth/me'){requestConfig=config;return new Promise(resolve=>{finish=resolve;});}
      return adapter(config);
    };
    render(<MemoryRouter initialEntries={['/sso-callback']}><AuthProvider><Session/></AuthProvider></MemoryRouter>);
    await waitFor(()=>expect(finish).toBeDefined());
    await act(async()=>{await signOut!();});
    await act(async()=>finish({status:200,statusText:'OK',headers:{},config:requestConfig,data:{success:true,data:walletUser}}));
    expect(screen.getByTestId('current-identity')).toHaveTextContent('Signed out');
    expect(localStorage.getItem('lms_session_marker')).toBeNull();
  });
  it('a background session check during a fresh wallet sign-in does not wipe it (first-try "Unable to verify")',async()=>{
    window.history.replaceState({},'','/sso-callback#token=wallet-token');
    const adapter=api.defaults.adapter as (config:any)=>Promise<any>;
    let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
    let sessionPosts=0;
    api.defaults.adapter=async(config)=>{
      // The cookie only exists once POST /auth/session completes; until then /auth/me is a 401, as on the server.
      if(config.url==='/auth/session'){sessionPosts++;await gate;}
      if(config.url==='/auth/me'&&!cookieToken){
        reads.push('cookie:null');
        throw new AxiosError('Unauthorized','ERR_BAD_REQUEST',config,undefined,{status:401,statusText:'Unauthorized',headers:{},config,data:{success:false}} as any);
      }
      return adapter(config);
    };
    render(<MemoryRouter initialEntries={['/sso-callback']}><AuthProvider><Session/></AuthProvider></MemoryRouter>);
    await waitFor(()=>expect(sessionPosts).toBe(1));
    // The wallet tab regains focus while the session is being established.
    await act(async()=>{window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('visibilitychange'));await Promise.resolve();});
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,20));});
    release();
    expect(await screen.findByText('Wallet dashboard')).toBeInTheDocument();
    expect(screen.getByTestId('current-identity')).toHaveTextContent('wallet-user');
    expect(screen.queryByText('Sign-in failed')).not.toBeInTheDocument();
    expect(reads).not.toContain('cookie:null');
  });
  it('another tab does not wipe a wallet sign-in that is still being established', async()=>{
    // This tab was already open; the wallet sign-in is finishing in a second tab that shares localStorage.
    const adapter=api.defaults.adapter as (config:any)=>Promise<any>;
    api.defaults.adapter=async(config)=>{
      if(config.url==='/auth/me'&&!cookieToken){
        reads.push('cookie:null');
        throw new AxiosError('Unauthorized','ERR_BAD_REQUEST',config,undefined,{status:401,statusText:'Unauthorized',headers:{},config,data:{success:false}} as any);
      }
      return adapter(config);
    };
    render(<MemoryRouter initialEntries={['/internal']}><AuthProvider><Session/></AuthProvider></MemoryRouter>);
    await waitFor(()=>expect(screen.getByTestId('current-identity')).toHaveTextContent('Signed out'));
    localStorage.setItem('lms_session_marker','other-tab-marker');
    localStorage.setItem('lms_session_pending',JSON.stringify({marker:'other-tab-marker',at:Date.now()}));
    reads.length=0;
    await act(async()=>{window.dispatchEvent(new Event('focus'));await new Promise(resolve=>setTimeout(resolve,20));});
    expect(reads).not.toContain('cookie:null');
    expect(localStorage.getItem('lms_session_marker')).toBe('other-tab-marker');
  });
});
