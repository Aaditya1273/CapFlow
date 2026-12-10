//// Transaction fixtures shared by the CapFlow logic tests. Test-only: no
//// validator imports this module.

use aiken/crypto.{ScriptHash}
use cardano/address.{Address, Script, from_script, from_verification_key}
use cardano/assets.{Assets}
use cardano/transaction.{InlineDatum, Input, NoDatum, Output, OutputReference}
use contracts_library/smart_wallet/types.{WalletDatum}

pub const own_hash: ScriptHash =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

pub const wallet_hash: ScriptHash =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

pub const usd_policy =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

pub const usd_name = "USDM"

pub const other_policy =
  #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

pub const wallet_token = "wallet"

pub const agent = #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"

pub const owner = #"0101010101010101010101010101010101010101010101010101010101"

pub const tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000000"

pub fn usd(quantity: Int) -> Assets {
  assets.from_asset(usd_policy, usd_name, quantity)
}

pub fn nft() -> Assets {
  assets.from_asset(wallet_hash, wallet_token, 1)
}

pub fn wallet_address() -> Address {
  from_script(wallet_hash)
}

pub fn payee_address() -> Address {
  from_verification_key(
    #"e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0",
  )
}

/// The NFT-bearing wallet UTxO with `value` (lovelace and assets, NFT added)
/// and `own_hash` mapped to `state` in `spenders`.
pub fn wallet_output(value: Assets, state: Data) -> Output {
  Output {
    address: wallet_address(),
    value: assets.merge(value, nft()),
    datum: InlineDatum(
      WalletDatum { spenders: [Pair(own_hash, state)], depositors: [] },
    ),
    reference_script: None,
  }
}

pub fn input_at(index: Int, output: Output) -> Input {
  Input {
    output_reference: OutputReference {
      transaction_id: tx_id,
      output_index: index,
    },
    output,
  }
}

pub fn wallet_input(value: Assets, state: Data) -> Input {
  input_at(0, wallet_output(value, state))
}

/// A plain output paying `value` to `address`, no datum.
pub fn pay(address: Address, value: Assets) -> Output {
  Output { address, value, datum: NoDatum, reference_script: None }
}

/// An NFT-less output at the wallet address: not wallet funds.
pub fn decoy_output(value: Assets) -> Output {
  pay(wallet_address(), value)
}

pub fn wallet_credential() {
  Script(wallet_hash)
}
