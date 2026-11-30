import type { ConfigNames, TypedFlatConfigItem } from '@antfu/eslint-config'
import type { FlatConfigComposer } from 'eslint-flat-config-utils'
import antfu from '@antfu/eslint-config'

const config: FlatConfigComposer<TypedFlatConfigItem, ConfigNames> = antfu({
  stylistic: false,
  rules: {
    // Ignore rules clashing with Oxfmt
    'unicorn/number-literal-case': 'off',
  },
})

export default config
