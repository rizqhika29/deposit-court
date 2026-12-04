# v0.4.0
# { "Depends": "py-genlayer:kzybg95x1gn21dw72m7hyg0maaap04n4nx55j9yt6fkdqxtz6bz0" }

import genlayer as gl
from genlayer.types import Address, u256


class Probe(gl.contract.Contract):
    @gl.public.write.payable
    def fund(self) -> None:
        pass

    @gl.public.write
    def send(self, to: str) -> None:
        gl.chain.Account(Address(to)).emit_transfer(value=u256(1))

    @gl.public.view
    def ping(self) -> str:
        return "pong"