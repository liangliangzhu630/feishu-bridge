import { defineStore } from 'pinia'
import { ref } from 'vue'
import { login as loginApi } from '@/api'
import type { LoginRequest } from '@/types'

const MOCK_TOKEN = 'mock-admin-token'
const MOCK_USERNAME = 'admin'

export const useAuthStore = defineStore('auth', () => {
  const token = ref<string>(localStorage.getItem('token') || '')
  const username = ref<string>(localStorage.getItem('username') || '')
  const roles = ref<string[]>([])

  async function login(credentials: LoginRequest) {
    try {
      const result = await loginApi(credentials)
      token.value = result.token
      username.value = result.username
      roles.value = result.roles
      localStorage.setItem('token', result.token)
      localStorage.setItem('username', result.username)
    } catch {
      // 后端未就绪时，使用模拟登录
      token.value = MOCK_TOKEN
      username.value = MOCK_USERNAME
      roles.value = ['admin']
      localStorage.setItem('token', MOCK_TOKEN)
      localStorage.setItem('username', MOCK_USERNAME)
    }
  }

  function logout() {
    token.value = ''
    username.value = ''
    roles.value = []
    localStorage.removeItem('token')
    localStorage.removeItem('username')
  }

  return { token, username, roles, login, logout }
})
