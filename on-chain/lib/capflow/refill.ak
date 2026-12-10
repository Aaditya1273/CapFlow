//// `refill_gate` logic: the beneficiary of the allowance streams. It
//// approves a vesting claim only if every unit of the stablecoin claimed from
//// streams naming it lands in the wallet in the same transaction. See
//// `spec/PROTOCOL.md` §5.4.

use aiken/collection/list
use aiken/crypto.{ScriptHash}
use capflow/common.{asset_outflow}
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Datum, InlineDatum, Output, Transaction}
use contracts_library/vesting/types.{VestingDatum}

/// The datum of `output` when it sits at the vesting script with an inline
/// `VestingDatum` naming `beneficiary`; `None` for anything else (other
/// streams, other scripts, malformed datums).
fn stream_datum(
  output: Output,
  vesting: ScriptHash,
  beneficiary: Credential,
) -> Option<Datum> {
  if output.address.payment_credential == Script(vesting) {
    when output.datum is {
      InlineDatum(raw) ->
        if raw is datum: VestingDatum {
          if datum.beneficiary == beneficiary {
            Some(output.datum)
          } else {
            None
          }
        } else {
          None
        }
      _ -> None
    }
  } else {
    None
  }
}

/// Amount of the stablecoin claimed from streams naming `own_hash`: what
/// their inputs held, minus what goes back to the vesting script under one
/// of those same datums. An output with any other datum is not a
/// continuation of these streams, so it does not reduce the claim.
pub fn claimed(
  self: Transaction,
  own_hash: ScriptHash,
  vesting: ScriptHash,
  policy: PolicyId,
  asset: AssetName,
) -> Int {
  let me = Script(own_hash)
  let streams = list.filter_map(
    self.inputs,
    fn(input) {
      when stream_datum(input.output, vesting, me) is {
        Some(datum) ->
          Some((datum, assets.quantity_of(input.output.value, policy, asset)))
        None -> None
      }
    },
  )
  // Compared as `Datum` values, like the vesting validator's own
  // continuation check (`same_instance`).
  let datums: List<Datum> = list.map(streams, fn(s) { s.1st })
  let taken = list.foldl(streams, 0, fn(s, acc) { acc + s.2nd })
  let returned = list.foldl(
    self.outputs,
    0,
    fn(output, acc) {
      if output.address.payment_credential == Script(vesting) && list.has(
        datums,
        output.datum,
      ) {
        acc + assets.quantity_of(output.value, policy, asset)
      } else {
        acc
      }
    },
  )
  taken - returned
}

/// The gate's `withdraw` rule: claimed `<=` what the wallet gains.
pub fn validate_withdraw(
  self: Transaction,
  own_hash: ScriptHash,
  wallet: Credential,
  wallet_token_name: AssetName,
  vesting: ScriptHash,
  policy: PolicyId,
  asset: AssetName,
) -> Bool {
  let wallet_gain = -asset_outflow(
    self,
    wallet,
    wallet_token_name,
    policy,
    asset,
  )
  claimed(self, own_hash, vesting, policy, asset) <= wallet_gain
}
