import { setGlobalDispatcher, EnvHttpProxyAgent } from 'undici';
if (process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.https_proxy) setGlobalDispatcher(new EnvHttpProxyAgent());
