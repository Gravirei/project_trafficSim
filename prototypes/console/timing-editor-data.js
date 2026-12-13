/* Timing-plans demo data (2026-12-12): codes, names, zones, leg angles, phase layouts and per-phase timings
   are from the local DB (junction_def, junction_subsystem, phase_timing, phase_durations).
   Modes and traffic volumes (veh/h per approach) are ILLUSTRATIVE: the DB does not store them. */
window.GW_TIMING = {
  junctions: [
    {
      code: 'T01',
      name: 'Greater Road',
      zone: 'West',
      mode: 'actuated',
      legs: [
        {
          k: 'E',
          a: 99,
          q: 672,
        },
        {
          k: 'S',
          a: 176,
          q: 360,
        },
        {
          k: 'W',
          a: 277,
          q: 624,
        },
        {
          k: 'N',
          a: 355,
          q: 288,
        },
      ],
      phases: [
        {
          n: 'E · W through + left',
          dur: 'thru',
          legs: ['E', 'W'],
        },
        {
          n: 'E · W right',
          dur: 'left',
          legs: ['E', 'W'],
        },
        {
          n: 'S · N through + left',
          dur: 'thru',
          legs: ['S', 'N'],
        },
        {
          n: 'S · N right',
          dur: 'left',
          legs: ['S', 'N'],
        },
      ],
      g: [14.0, 5.0, 14.0, 5.0],
      lo: [5.0, 5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T02',
      name: 'Ghosh Para Road',
      zone: 'West',
      mode: 'ai',
      legs: [
        {
          k: 'N',
          a: 5,
          q: 240,
        },
        {
          k: 'E',
          a: 94,
          q: 456,
        },
        {
          k: 'W',
          a: 272,
          q: 408,
        },
      ],
      phases: [
        {
          n: 'N all movements',
          dur: 'thru',
          legs: ['N'],
        },
        {
          n: 'E all movements',
          dur: 'thru',
          legs: ['E'],
        },
        {
          n: 'W all movements',
          dur: 'thru',
          legs: ['W'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T03',
      name: 'Dhaka - Rajshahi Highway',
      zone: 'Highway',
      mode: 'actuated',
      legs: [
        {
          k: 'NE',
          a: 65,
          q: 360,
        },
        {
          k: 'SW',
          a: 222,
          q: 216,
        },
        {
          k: 'W',
          a: 260,
          q: 408,
        },
      ],
      phases: [
        {
          n: 'NE all movements',
          dur: 'thru',
          legs: ['NE'],
        },
        {
          n: 'SW all movements',
          dur: 'thru',
          legs: ['SW'],
        },
        {
          n: 'W all movements',
          dur: 'thru',
          legs: ['W'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T04',
      name: 'Sagarpara to Resompotti',
      zone: 'Central',
      mode: 'actuated',
      legs: [
        {
          k: 'N',
          a: 22,
          q: 144,
        },
        {
          k: 'E',
          a: 109,
          q: 168,
        },
        {
          k: 'S',
          a: 195,
          q: 528,
        },
        {
          k: 'NW',
          a: 296,
          q: 192,
        },
      ],
      phases: [
        {
          n: 'N all movements',
          dur: 'thru',
          legs: ['N'],
        },
        {
          n: 'E all movements',
          dur: 'thru',
          legs: ['E'],
        },
        {
          n: 'S all movements',
          dur: 'thru',
          legs: ['S'],
        },
        {
          n: 'NW all movements',
          dur: 'thru',
          legs: ['NW'],
        },
      ],
      g: [14.0, 14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T05',
      name: 'Natore Road',
      zone: 'Central',
      mode: 'ai',
      legs: [
        {
          k: 'E',
          a: 101,
          q: 384,
        },
        {
          k: 'W',
          a: 264,
          q: 552,
        },
        {
          k: 'W2',
          a: 287,
          q: 144,
        },
      ],
      phases: [
        {
          n: 'E all movements',
          dur: 'thru',
          legs: ['E'],
        },
        {
          n: 'W all movements',
          dur: 'thru',
          legs: ['W'],
        },
        {
          n: 'W2 all movements',
          dur: 'thru',
          legs: ['W2'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T06',
      name: 'Upohar Cinema Hall Road',
      zone: 'North',
      mode: 'ai',
      legs: [
        {
          k: 'N',
          a: 20,
          q: 504,
        },
        {
          k: 'E',
          a: 95,
          q: 264,
        },
        {
          k: 'S',
          a: 199,
          q: 144,
        },
      ],
      phases: [
        {
          n: 'N all movements',
          dur: 'thru',
          legs: ['N'],
        },
        {
          n: 'E all movements',
          dur: 'thru',
          legs: ['E'],
        },
        {
          n: 'S all movements',
          dur: 'thru',
          legs: ['S'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T07',
      name: 'New Market Rd',
      zone: 'Central',
      mode: 'fixed',
      legs: [
        {
          k: 'N',
          a: 20,
          q: 168,
        },
        {
          k: 'NE',
          a: 54,
          q: 432,
        },
        {
          k: 'SW',
          a: 211,
          q: 432,
        },
      ],
      phases: [
        {
          n: 'N all movements',
          dur: 'thru',
          legs: ['N'],
        },
        {
          n: 'NE all movements',
          dur: 'thru',
          legs: ['NE'],
        },
        {
          n: 'SW all movements',
          dur: 'thru',
          legs: ['SW'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T08',
      name: 'Airport Road',
      zone: 'North',
      mode: 'actuated',
      legs: [
        {
          k: 'N',
          a: 22,
          q: 168,
        },
        {
          k: 'S',
          a: 179,
          q: 288,
        },
        {
          k: 'SW',
          a: 235,
          q: 168,
        },
      ],
      phases: [
        {
          n: 'N all movements',
          dur: 'thru',
          legs: ['N'],
        },
        {
          n: 'S all movements',
          dur: 'thru',
          legs: ['S'],
        },
        {
          n: 'SW all movements',
          dur: 'thru',
          legs: ['SW'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T09',
      name: 'Rajshahi Medical College Road',
      zone: 'West',
      mode: 'actuated',
      legs: [
        {
          k: 'E',
          a: 108,
          q: 528,
        },
        {
          k: 'W',
          a: 278,
          q: 432,
        },
        {
          k: 'NW',
          a: 306,
          q: 144,
        },
      ],
      phases: [
        {
          n: 'E all movements',
          dur: 'thru',
          legs: ['E'],
        },
        {
          n: 'W all movements',
          dur: 'thru',
          legs: ['W'],
        },
        {
          n: 'NW all movements',
          dur: 'thru',
          legs: ['NW'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T10',
      name: 'Shahmukhdum Thana Road',
      zone: 'North',
      mode: 'actuated',
      legs: [
        {
          k: 'NE',
          a: 27,
          q: 552,
        },
        {
          k: 'S',
          a: 162,
          q: 192,
        },
        {
          k: 'N',
          a: 355,
          q: 288,
        },
      ],
      phases: [
        {
          n: 'NE all movements',
          dur: 'thru',
          legs: ['NE'],
        },
        {
          n: 'S all movements',
          dur: 'thru',
          legs: ['S'],
        },
        {
          n: 'N all movements',
          dur: 'thru',
          legs: ['N'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T11',
      name: 'Dhaka - Rajshahi Highway',
      zone: 'Highway',
      mode: 'actuated',
      legs: [
        {
          k: 'NE',
          a: 64,
          q: 552,
        },
        {
          k: 'SE',
          a: 142,
          q: 144,
        },
        {
          k: 'SW',
          a: 241,
          q: 552,
        },
      ],
      phases: [
        {
          n: 'NE all movements',
          dur: 'thru',
          legs: ['NE'],
        },
        {
          n: 'SE all movements',
          dur: 'thru',
          legs: ['SE'],
        },
        {
          n: 'SW all movements',
          dur: 'thru',
          legs: ['SW'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T12',
      name: 'Dhaka - Rajshahi Highway',
      zone: 'Highway',
      mode: 'actuated',
      legs: [
        {
          k: 'NE',
          a: 65,
          q: 552,
        },
        {
          k: 'W',
          a: 253,
          q: 408,
        },
        {
          k: 'W2',
          a: 283,
          q: 144,
        },
        {
          k: 'N',
          a: 359,
          q: 288,
        },
      ],
      phases: [
        {
          n: 'NE all movements',
          dur: 'thru',
          legs: ['NE'],
        },
        {
          n: 'W all movements',
          dur: 'thru',
          legs: ['W'],
        },
        {
          n: 'W2 all movements',
          dur: 'thru',
          legs: ['W2'],
        },
        {
          n: 'N all movements',
          dur: 'thru',
          legs: ['N'],
        },
      ],
      g: [14.0, 14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T13',
      name: 'Fultola Ghat Road',
      zone: 'Highway',
      mode: 'actuated',
      legs: [
        {
          k: 'E',
          a: 109,
          q: 144,
        },
        {
          k: 'S',
          a: 163,
          q: 528,
        },
        {
          k: 'NW',
          a: 306,
          q: 216,
        },
      ],
      phases: [
        {
          n: 'E all movements',
          dur: 'thru',
          legs: ['E'],
        },
        {
          n: 'S all movements',
          dur: 'thru',
          legs: ['S'],
        },
        {
          n: 'NW all movements',
          dur: 'thru',
          legs: ['NW'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T14',
      name: 'Jalaluddin Ahmad Road',
      zone: 'North',
      mode: 'fixed',
      legs: [
        {
          k: 'N',
          a: 19,
          q: 528,
        },
        {
          k: 'E',
          a: 101,
          q: 192,
        },
        {
          k: 'S',
          a: 198,
          q: 432,
        },
        {
          k: 'W',
          a: 279,
          q: 144,
        },
      ],
      phases: [
        {
          n: 'N all movements',
          dur: 'thru',
          legs: ['N'],
        },
        {
          n: 'E all movements',
          dur: 'thru',
          legs: ['E'],
        },
        {
          n: 'S all movements',
          dur: 'thru',
          legs: ['S'],
        },
        {
          n: 'W all movements',
          dur: 'thru',
          legs: ['W'],
        },
      ],
      g: [14.0, 14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T15',
      name: 'Greater Road',
      zone: 'West',
      mode: 'actuated',
      legs: [
        {
          k: 'NE',
          a: 29,
          q: 336,
        },
        {
          k: 'E',
          a: 87,
          q: 432,
        },
        {
          k: 'W',
          a: 266,
          q: 216,
        },
      ],
      phases: [
        {
          n: 'NE all movements',
          dur: 'thru',
          legs: ['NE'],
        },
        {
          n: 'E all movements',
          dur: 'thru',
          legs: ['E'],
        },
        {
          n: 'W all movements',
          dur: 'thru',
          legs: ['W'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T16',
      name: 'Upashahar Road',
      zone: 'North',
      mode: 'actuated',
      legs: [
        {
          k: 'E',
          a: 93,
          q: 528,
        },
        {
          k: 'S',
          a: 192,
          q: 192,
        },
        {
          k: 'W',
          a: 280,
          q: 552,
        },
      ],
      phases: [
        {
          n: 'E all movements',
          dur: 'thru',
          legs: ['E'],
        },
        {
          n: 'S all movements',
          dur: 'thru',
          legs: ['S'],
        },
        {
          n: 'W all movements',
          dur: 'thru',
          legs: ['W'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T17',
      name: 'Upashahar Road',
      zone: 'North',
      mode: 'actuated',
      legs: [
        {
          k: 'E',
          a: 87,
          q: 336,
        },
        {
          k: 'E2',
          a: 109,
          q: 528,
        },
        {
          k: 'W',
          a: 279,
          q: 240,
        },
      ],
      phases: [
        {
          n: 'E all movements',
          dur: 'thru',
          legs: ['E'],
        },
        {
          n: 'E2 all movements',
          dur: 'thru',
          legs: ['E2'],
        },
        {
          n: 'W all movements',
          dur: 'thru',
          legs: ['W'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T18',
      name: 'Natore Road',
      zone: 'Central',
      mode: 'actuated',
      legs: [
        {
          k: 'NE',
          a: 63,
          q: 192,
        },
        {
          k: 'SE',
          a: 133,
          q: 552,
        },
        {
          k: 'W',
          a: 275,
          q: 552,
        },
        {
          k: 'NW',
          a: 301,
          q: 264,
        },
      ],
      phases: [
        {
          n: 'NE all movements',
          dur: 'thru',
          legs: ['NE'],
        },
        {
          n: 'SE all movements',
          dur: 'thru',
          legs: ['SE'],
        },
        {
          n: 'W all movements',
          dur: 'thru',
          legs: ['W'],
        },
        {
          n: 'NW all movements',
          dur: 'thru',
          legs: ['NW'],
        },
      ],
      g: [14.0, 14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T19',
      name: 'Ghoramara Post Office Road',
      zone: 'Central',
      mode: 'actuated',
      legs: [
        {
          k: 'N',
          a: 4,
          q: 384,
        },
        {
          k: 'SE',
          a: 116,
          q: 192,
        },
        {
          k: 'W',
          a: 268,
          q: 528,
        },
      ],
      phases: [
        {
          n: 'N all movements',
          dur: 'thru',
          legs: ['N'],
        },
        {
          n: 'SE all movements',
          dur: 'thru',
          legs: ['SE'],
        },
        {
          n: 'W all movements',
          dur: 'thru',
          legs: ['W'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T20',
      name: 'Station Road',
      zone: 'North',
      mode: 'actuated',
      legs: [
        {
          k: 'E',
          a: 100,
          q: 168,
        },
        {
          k: 'S',
          a: 181,
          q: 552,
        },
        {
          k: 'W',
          a: 279,
          q: 144,
        },
        {
          k: 'N',
          a: 360,
          q: 264,
        },
      ],
      phases: [
        {
          n: 'E all movements',
          dur: 'thru',
          legs: ['E'],
        },
        {
          n: 'S all movements',
          dur: 'thru',
          legs: ['S'],
        },
        {
          n: 'W all movements',
          dur: 'thru',
          legs: ['W'],
        },
        {
          n: 'N all movements',
          dur: 'thru',
          legs: ['N'],
        },
      ],
      g: [14.0, 14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T21',
      name: 'RAJSHAHI T21',
      zone: 'Central',
      mode: 'fixed',
      legs: [
        {
          k: 'E',
          a: 99,
          q: 480,
        },
        {
          k: 'W',
          a: 272,
          q: 528,
        },
        {
          k: 'NW',
          a: 307,
          q: 432,
        },
      ],
      phases: [
        {
          n: 'E all movements',
          dur: 'thru',
          legs: ['E'],
        },
        {
          n: 'W all movements',
          dur: 'thru',
          legs: ['W'],
        },
        {
          n: 'NW all movements',
          dur: 'thru',
          legs: ['NW'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T22',
      name: 'RAJSHAHI T22',
      zone: 'East',
      mode: 'actuated',
      legs: [
        {
          k: 'N',
          a: 16,
          q: 360,
        },
        {
          k: 'S',
          a: 183,
          q: 456,
        },
        {
          k: 'SW',
          a: 217,
          q: 552,
        },
      ],
      phases: [
        {
          n: 'N all movements',
          dur: 'thru',
          legs: ['N'],
        },
        {
          n: 'S all movements',
          dur: 'thru',
          legs: ['S'],
        },
        {
          n: 'SW all movements',
          dur: 'thru',
          legs: ['SW'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T23',
      name: 'RAJSHAHI T23',
      zone: 'West',
      mode: 'actuated',
      legs: [
        {
          k: 'NE',
          a: 27,
          q: 456,
        },
        {
          k: 'S',
          a: 193,
          q: 384,
        },
        {
          k: 'SW',
          a: 220,
          q: 336,
        },
      ],
      phases: [
        {
          n: 'NE all movements',
          dur: 'thru',
          legs: ['NE'],
        },
        {
          n: 'S all movements',
          dur: 'thru',
          legs: ['S'],
        },
        {
          n: 'SW all movements',
          dur: 'thru',
          legs: ['SW'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T24',
      name: 'RAJSHAHI T24',
      zone: 'West',
      mode: 'actuated',
      legs: [
        {
          k: 'SE',
          a: 115,
          q: 288,
        },
        {
          k: 'S',
          a: 201,
          q: 240,
        },
        {
          k: 'NW',
          a: 303,
          q: 288,
        },
      ],
      phases: [
        {
          n: 'SE all movements',
          dur: 'thru',
          legs: ['SE'],
        },
        {
          n: 'S all movements',
          dur: 'thru',
          legs: ['S'],
        },
        {
          n: 'NW all movements',
          dur: 'thru',
          legs: ['NW'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T25',
      name: 'RAJSHAHI T25',
      zone: 'East',
      mode: 'actuated',
      legs: [
        {
          k: 'E',
          a: 100,
          q: 168,
        },
        {
          k: 'S',
          a: 173,
          q: 552,
        },
        {
          k: 'W',
          a: 280,
          q: 336,
        },
        {
          k: 'N',
          a: 353,
          q: 504,
        },
      ],
      phases: [
        {
          n: 'E all movements',
          dur: 'thru',
          legs: ['E'],
        },
        {
          n: 'S all movements',
          dur: 'thru',
          legs: ['S'],
        },
        {
          n: 'W all movements',
          dur: 'thru',
          legs: ['W'],
        },
        {
          n: 'N all movements',
          dur: 'thru',
          legs: ['N'],
        },
      ],
      g: [14.0, 14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T26',
      name: 'RAJSHAHI T26',
      zone: 'East',
      mode: 'actuated',
      legs: [
        {
          k: 'NE',
          a: 65,
          q: 480,
        },
        {
          k: 'E',
          a: 96,
          q: 360,
        },
        {
          k: 'W',
          a: 253,
          q: 456,
        },
      ],
      phases: [
        {
          n: 'NE all movements',
          dur: 'thru',
          legs: ['NE'],
        },
        {
          n: 'E all movements',
          dur: 'thru',
          legs: ['E'],
        },
        {
          n: 'W all movements',
          dur: 'thru',
          legs: ['W'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T27',
      name: 'RAJSHAHI T27',
      zone: 'East',
      mode: 'actuated',
      legs: [
        {
          k: 'E',
          a: 89,
          q: 336,
        },
        {
          k: 'W',
          a: 252,
          q: 168,
        },
        {
          k: 'W2',
          a: 280,
          q: 192,
        },
      ],
      phases: [
        {
          n: 'E all movements',
          dur: 'thru',
          legs: ['E'],
        },
        {
          n: 'W all movements',
          dur: 'thru',
          legs: ['W'],
        },
        {
          n: 'W2 all movements',
          dur: 'thru',
          legs: ['W2'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
    {
      code: 'T28',
      name: 'RAJSHAHI T28',
      zone: 'Highway',
      mode: 'actuated',
      legs: [
        {
          k: 'E',
          a: 77,
          q: 504,
        },
        {
          k: 'SE',
          a: 124,
          q: 432,
        },
        {
          k: 'W',
          a: 283,
          q: 240,
        },
      ],
      phases: [
        {
          n: 'E all movements',
          dur: 'thru',
          legs: ['E'],
        },
        {
          n: 'SE all movements',
          dur: 'thru',
          legs: ['SE'],
        },
        {
          n: 'W all movements',
          dur: 'thru',
          legs: ['W'],
        },
      ],
      g: [14.0, 14.0, 14.0],
      lo: [5.0, 5.0, 5.0],
      hi: [60.0, 60.0, 60.0],
      yellow: 3.0,
      allred: 2.0,
    },
  ],
  aiCodes: ['T02', 'T05', 'T06'],
};
