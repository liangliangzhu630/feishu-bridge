import axios from 'axios'
import type { AxiosRequestConfig, AxiosResponse } from 'axios'
import { ElMessage } from 'element-plus'

export interface BridgeRequestConfig extends AxiosRequestConfig {
  silent?: boolean
}

const request = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || '/api',
  timeout: 15000,
})

// Request interceptor: attach token
request.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token')
    if (token) {
      config.headers.Authorization = `Bearer ${token}`
    }
    return config
  },
  (error) => Promise.reject(error),
)

// Response interceptor: unwrap data, handle errors
// Backend returns raw JSON (no { code, data } envelope), so we just pass through response.data
request.interceptors.response.use(
  (response: AxiosResponse) => {
    return response
  },
  (error) => {
    const config: BridgeRequestConfig | undefined = error.config
    if (axios.isCancel(error) || config?.silent) return Promise.reject(error)
    const status = error.response?.status
    const message = error.response?.data?.message || error.message || '网络错误'
    if (status === 401) {
      ElMessage.error('控制台未授权，请用 npm run dev:all 自动打开的页面，或重新打开带授权的控制台链接。')
    } else if (status === 404) {
      ElMessage.error('接口不存在：' + message)
    } else if (status >= 500) {
      ElMessage.error('服务器错误：' + message)
    } else {
      ElMessage.error(message)
    }
    return Promise.reject(error)
  },
)

export default request
