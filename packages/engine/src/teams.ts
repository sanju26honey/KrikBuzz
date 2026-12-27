import type { TeamRef } from '@krikbuzz/contracts';
import { draw } from './rng.js';

export interface Player {
  name: string;
  /** 0–1; 0.5 is average. */
  batting: number;
  bowling: number;
}

export interface Team extends TeamRef {
  /** Batting order, 11 players. The last six bowl. */
  players: Player[];
}

function team(id: string, name: string, short: string, teamNo: number, surnames: string): Team {
  const initials = 'ARSVKMDPNTJ';
  const players = surnames.split(' ').map((surname, i) => ({
    name: `${initials.charAt((i + teamNo * 3) % initials.length)}. ${surname}`,
    // Top order bats better, bowlers bowl better; a little seeded spread around that.
    batting: (i < 6 ? 0.62 : 0.34) + (draw(teamNo, i, 0) - 0.5) * 0.3,
    bowling: (i >= 5 ? 0.6 : 0.35) + (draw(teamNo, i, 1) - 0.5) * 0.3,
  }));
  return { id, name, short, players };
}

export const TEAMS = {
  bangalore: team(
    'bangalore',
    'Bangalore Bulls',
    'BLR',
    1,
    'Kale Joshi Gokhale Pawar Jadhav Shinde Deshmukh Patil Bhosale More Sathe',
  ),
  kochi: team(
    'kochi',
    'Kochi Krakens',
    'KOC',
    2,
    'Menon Nair Pillai Kurup Varghese Thomas Mathew Warrier Panicker Joseph Das',
  ),
  jaipur: team(
    'jaipur',
    'Jaipur Jackals',
    'JAI',
    3,
    'Rathore Shekhawat Meena Sharma Saini Gurjar Choudhary Bhati Soni Mathur Ranawat',
  ),
  chennai: team(
    'chennai',
    'Chennai Cyclones',
    'CHE',
    4,
    'Raman Iyer Murugan Selvam Kannan Balaji Sundar Ganesan Prakash Vel Anand',
  ),
  kolkata: team(
    'kolkata',
    'Kolkata Kites',
    'KOL',
    5,
    'Banerjee Ghosh Sen Bose Dutta Roy Mitra Saha Pal Chatterjee Mondal',
  ),
  delhi: team(
    'delhi',
    'Delhi Dynamos',
    'DEL',
    6,
    'Malhotra Kapoor Khanna Arora Sethi Bedi Chopra Sodhi Grover Tandon Dhawan',
  ),
} as const;
