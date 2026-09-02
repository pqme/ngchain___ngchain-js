/** @ngchain/react — multi-wallet connect kit (native ngchain + EVM migration). */
export {
  NgWalletProvider,
  useNgWallet,
  type NgWalletContextValue,
  type NgWalletProviderProps,
  type ConnectionType,
} from './context.js';
export { useAccount, useNetwork, useBalance, useSendTransfer, type BalanceState } from './hooks.js';
export { ConnectButton, type ConnectButtonProps } from './ConnectButton.js';
export {
  useEip6963Providers,
  connectEvmWallet,
  type Eip6963ProviderDetail,
  type Eip6963ProviderInfo,
  type EvmLink,
} from './evm.js';

// re-export the SDK bits dapps commonly need
export {
  NgMethod,
  Network,
  type NgProvider,
  EvmSigner,
  EvmRawSignUnsupported,
  linkEvmAccount,
  ngchainAddressFromPubkey,
  evmAddressFromPubkey,
  baseUnitsToNg,
  ngToBaseUnits,
} from '@ngchain/sdk';
