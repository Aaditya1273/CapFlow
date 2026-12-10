use aiken/interval
use capflow/refill.{claimed, validate_withdraw}
use capflow/test_kit.{
  input_at, own_hash, pay, payee_address, usd, usd_name, usd_policy,
  wallet_credential, wallet_input, wallet_output, wallet_token,
}
use cardano/address.{Address, Script, VerificationKey, from_script}
use cardano/assets
use cardano/certificate.{RegisterCredential, UnregisterCredential}
use cardano/transaction.{InlineDatum, Output, Transaction, placeholder}
use contracts_library/vesting/types.{VestedAsset, VestingDatum}
use contracts_library/withdraw_zero

const vesting_hash = #"f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0"

fn vesting_address() -> Address {
  from_script(vesting_hash)
}

/// A stream naming `beneficiary`; `salt` makes two streams' datums differ.
fn stream(beneficiary: ByteArray, salt: Int) -> Data {
  let d: Data = VestingDatum {
    beneficiary: Script(beneficiary),
    locker: VerificationKey(
      #"0101010101010101010101010101010101010101010101010101010101",
    ),
    vesting: [VestedAsset { policy: usd_policy, name: usd_name, total: 1000 }],
    start_time: 0,
    end_time: 1000 + salt,
    recovery_time: 2000,
  }
  d
}

fn at_vesting(amount: Int, datum: Data) -> Output {
  Output {
    address: vesting_address(),
    value: usd(amount),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

fn zero() -> Data {
  let d: Data = 0
  d
}

/// One stream holding 1000 claimed down to `remainder`, the wallet going
/// from 0 to `deposited`, plus `extra` outputs.
fn refill(remainder: Int, deposited: Int, extra: List<Output>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      wallet_input(usd(0), zero()),
      input_at(1, at_vesting(1000, stream(own_hash, 0))),
    ],
    outputs: [
      wallet_output(usd(deposited), zero()),
      at_vesting(remainder, stream(own_hash, 0)),
      ..extra
    ],
    validity_range: interval.between(500, 600),
  }
}

fn check(tx: Transaction) -> Bool {
  validate_withdraw(
    tx,
    own_hash,
    wallet_credential(),
    wallet_token,
    vesting_hash,
    usd_policy,
    usd_name,
  )
}

test refill_claim_to_wallet_ok() {
  check(refill(700, 300, []))
}

test refill_full_claim_ok() {
  check(
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(usd(0), zero()),
        input_at(1, at_vesting(1000, stream(own_hash, 0))),
      ],
      outputs: [wallet_output(usd(1000), zero())],
    },
  )
}

test refill_claim_elsewhere_fails() fail {
  // The cranker sends the claimed 300 to itself instead of the wallet.
  check(refill(700, 0, [pay(payee_address(), usd(300))]))
}

test refill_partial_diversion_fails() fail {
  // 300 claimed, only 200 deposited.
  check(refill(700, 200, [pay(payee_address(), usd(100))]))
}

test refill_fake_continuation_not_counted() fail {
  // The remainder goes back to the vesting address under a *different*
  // datum (a stream the cranker controls). It is not a continuation, so the
  // full 1000 counts as claimed and a 300 deposit does not cover it.
  check(
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(usd(0), zero()),
        input_at(1, at_vesting(1000, stream(own_hash, 0))),
      ],
      outputs: [
        wallet_output(usd(300), zero()),
        at_vesting(700, stream(#"ee", 0)),
      ],
    },
  )
}

test refill_two_streams_one_deposit_fails() fail {
  // Two streams each give up 300; the wallet only gains 300.
  check(
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(usd(0), zero()),
        input_at(1, at_vesting(1000, stream(own_hash, 0))),
        input_at(2, at_vesting(1000, stream(own_hash, 1))),
      ],
      outputs: [
        wallet_output(usd(300), zero()),
        at_vesting(700, stream(own_hash, 0)),
        at_vesting(700, stream(own_hash, 1)),
        pay(payee_address(), usd(300)),
      ],
    },
  )
}

test refill_two_streams_both_deposited_ok() {
  check(
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(usd(0), zero()),
        input_at(1, at_vesting(1000, stream(own_hash, 0))),
        input_at(2, at_vesting(1000, stream(own_hash, 1))),
      ],
      outputs: [
        wallet_output(usd(600), zero()),
        at_vesting(700, stream(own_hash, 0)),
        at_vesting(700, stream(own_hash, 1)),
      ],
    },
  )
}

test refill_other_beneficiary_not_counted() {
  // A stream naming someone else is not this gate's business.
  claimed(
    Transaction {
      ..placeholder,
      inputs: [input_at(1, at_vesting(1000, stream(#"ee", 0)))],
      outputs: [pay(payee_address(), usd(1000))],
    },
    own_hash,
    vesting_hash,
    usd_policy,
    usd_name,
  ) == 0
}

test refill_wallet_without_nft_not_counted() fail {
  // Depositing into an NFT-less output at the wallet address does not count.
  check(
    refill(
      700,
      0,
      [
        Output {
          address: from_script(test_kit.wallet_hash),
          value: usd(300),
          datum: InlineDatum(zero()),
          reference_script: None,
        },
      ],
    ),
  )
}

test refill_gate_accepts_registration() {
  withdraw_zero.accept_registration(
    RegisterCredential { credential: Script(own_hash), deposit: Never },
  )
}

test refill_gate_refuses_unregister() {
  !withdraw_zero.accept_registration(
    UnregisterCredential { credential: Script(own_hash), refund: Never },
  )
}

test refill_ignores_ada_only_value() {
  // Lovelace in the stream (min-UTxO) is not the stablecoin and is not
  // counted either way.
  assets.lovelace_of(usd(5)) == 0 && check(
    refill(700, 300, [pay(payee_address(), assets.from_lovelace(2_000_000))]),
  )
}
