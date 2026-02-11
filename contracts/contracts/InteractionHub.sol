// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

contract InteractionHub {
    event Tipped(uint256 indexed agentId, address indexed from, uint256 amount);

    function tip(uint256 agentId) external payable {
        require(msg.value > 0, "tip must be > 0");
        emit Tipped(agentId, msg.sender, msg.value);
    }
}
